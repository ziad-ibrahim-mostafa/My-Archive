import React from 'react';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getActiveLocale } from '@/lib/i18n/request';
import {
  formatAppDate,
  formatAppNumber,
  formatReadTimeLabel,
} from '@/lib/i18n/config';
import { getViewerContext } from '@/lib/auth/session';
import { isBootstrapNeeded } from '@/lib/services/devices';
import { getAdminArticleById } from '@/lib/services/articles';
import { renderMarkdown } from '@/lib/markdown/render';
import { computeContentMetrics } from '@/lib/markdown/metrics';
import { ArticleContentView } from '@/components/article/ArticleContentView';
import { ArticleAttachmentsList } from '@/components/article/ArticleAttachmentsList';
import { TableOfContentsView } from '@/components/article/TableOfContentsView';

export const dynamic = 'force-dynamic';

export default async function AdminArticlePreviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const ctx = await getViewerContext();
  const locale = await getActiveLocale();
  const t = await getTranslations('editor');
  const tAdmin = await getTranslations('admin');
  const tReading = await getTranslations('reading');

  if (ctx.role === 'recovery') {
    redirect('/auth/recover');
  }

  if (ctx.role === 'anonymous') {
    if (isBootstrapNeeded()) {
      redirect('/auth/bootstrap');
    }
    notFound();
  }

  if (ctx.role !== 'admin') {
    redirect('/admin');
  }

  let article;
  try {
    article = getAdminArticleById(ctx, id);
  } catch {
    notFound();
  }

  // Render active working copy if one exists, otherwise the saved article text
  const activeTitle = article.working_copy?.title ?? article.title;
  const activeExcerpt = article.working_copy?.excerpt ?? article.excerpt;
  const activeContentMd =
    article.working_copy?.content_md ?? article.content_md;

  const rendered = await renderMarkdown(activeContentMd, {
    unlistedToken: article.unlisted_token,
    copyLabel: t('copyCode'),
  });
  const hasToc = rendered.toc.length >= 3;

  const metrics = computeContentMetrics(
    activeTitle,
    activeExcerpt,
    activeContentMd
  );

  const catName =
    locale === 'ar' ? article.category_name_ar : article.category_name_en;

  return (
    <div className="w-full space-y-8">
      {/* Preview Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 p-3.5 border border-[var(--accent)] rounded-[4px] bg-[var(--surface)] text-xs">
        <div className="flex items-center gap-3">
          <Link
            href={`/admin/articles/${article.id}`}
            className="font-semibold text-[var(--accent)] hover:underline"
          >
            {locale === 'ar' ? '→' : '←'} {tAdmin('actionEdit')}
          </Link>
          <span>·</span>
          <span>
            {t('adminPreviewHeader', {
              status:
                article.status === 'published'
                  ? tAdmin('badgePublished')
                  : tAdmin('badgeDraft'),
              visibility:
                article.visibility === 'public'
                  ? tAdmin('badgePublic')
                  : article.visibility === 'unlisted'
                    ? tAdmin('badgeUnlisted')
                    : tAdmin('badgePrivate'),
            })}
          </span>
          {article.working_copy && (
            <span className="px-2 py-0.5 rounded border border-[var(--accent)] text-[var(--accent)] font-medium">
              {tAdmin('badgeWorkingCopy')}
            </span>
          )}
        </div>
        <span dir="ltr" className="font-mono text-[var(--text-muted)]">
          /{article.slug} · v{formatAppNumber(article.version, locale)}
        </span>
      </div>

      {/* Editorial Article Layout with Sticky Side-Rail TOC on ≥1280px */}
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
          className={`${hasToc ? 'xl:col-span-9' : 'w-full'} space-y-6 min-w-0`}
        >
          <header className="space-y-3 border-b border-[var(--border)] pb-6">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[var(--accent)]">
              {catName && <span>{catName} ·</span>}
              <span>{formatReadTimeLabel(metrics.readingTimeMin, locale)}</span>
            </div>

            <h1
              dir="auto"
              className="text-3xl sm:text-4xl font-semibold tracking-tight leading-tight"
            >
              {activeTitle}
            </h1>

            {activeExcerpt && (
              <p
                dir="auto"
                className="text-base sm:text-lg text-[var(--text-muted)] leading-relaxed"
              >
                {activeExcerpt}
              </p>
            )}

            <div className="text-xs text-[var(--text-muted)] font-mono pt-1">
              {formatAppDate(
                article.published_at ?? article.created_at,
                locale
              )}{' '}
              ·{' '}
              {tReading('updatedOn', {
                date: formatAppDate(article.content_updated_at, locale),
              })}
            </div>
          </header>

          {/* Collapsible TOC below 1280px */}
          <div className="xl:hidden">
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
            copyLabel={t('copyCode')}
            copiedLabel={t('copiedCode')}
          />

          <ArticleAttachmentsList
            attachments={article.attachments}
            locale={locale}
            titleLabel={tReading('attachmentsTitle')}
            downloadLabel={tReading('downloadAttachment')}
            unlistedToken={article.unlisted_token}
          />

          {article.tags.length > 0 && (
            <footer className="pt-6 border-t border-[var(--border)] flex flex-wrap items-center gap-2 text-[13px] text-[var(--text)]">
              {article.tags.map((tg) => (
                <span
                  key={tg.id}
                  className="min-h-[34px] max-w-full px-3 py-1.5 text-[13px] rounded-[6px] border border-transparent bg-[var(--surface)]/75 text-[var(--text)] inline-flex items-center font-medium"
                >
                  <bdi>{tg.name}</bdi>
                </span>
              ))}
            </footer>
          )}
        </article>

        {/* Sticky TOC Side Rail (≥1280px) */}
        {hasToc && (
          <aside className="hidden xl:block xl:col-span-3 sticky top-20 self-start">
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
