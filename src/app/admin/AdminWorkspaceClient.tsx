'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { formatAppDate, formatAppNumber, type AppLocale } from '@/lib/i18n/config';
import type { ArticleRecord } from '@/lib/services/articles';
import { AdminSubNav } from '@/components/admin/AdminSubNav';

interface Props {
  locale: AppLocale;
  initialArticles: ArticleRecord[];
  initialFavoriteIds: string[];
  summary: {
    published: number;
    drafts: number;
    privateCount: number;
    unlistedCount: number;
    trashCount: number;
    workingCopiesCount: number;
  };
  safetyInfo: {
    sqliteVersion: string;
    journalMode: string;
    settingsCount: number;
    activeDevicesCount: number;
    remainingCodesCount: number;
  };
}

export function AdminWorkspaceClient({
  locale,
  initialArticles,
  initialFavoriteIds,
  summary,
  safetyInfo,
}: Props) {
  const t = useTranslations('admin');
  const router = useRouter();

  const [articles, setArticles] = useState<ArticleRecord[]>(initialArticles);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [visFilter, setVisFilter] = useState<string>('');
  const [wcOnly, setWcOnly] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [undoTarget, setUndoTarget] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(
    new Set(initialFavoriteIds)
  );
  const [featuredOnly, setFeaturedOnly] = useState<boolean>(false);
  const [favOnly, setFavOnly] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const filtered = articles.filter((a) => {
    if (statusFilter && a.status !== statusFilter) return false;
    if (visFilter && a.visibility !== visFilter) return false;
    if (wcOnly && !a.working_copy) return false;
    if (featuredOnly && a.is_featured !== 1) return false;
    if (favOnly && !favoriteIds.has(a.id)) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const inTitle = a.title.toLowerCase().includes(q);
      const inSlug = a.slug.toLowerCase().includes(q);
      const inExcerpt = a.excerpt.toLowerCase().includes(q);
      if (!inTitle && !inSlug && !inExcerpt) return false;
    }
    return true;
  });

  async function handleTrash(article: ArticleRecord) {
    setBusyId(article.id);
    try {
      const res = await fetch(`/api/admin/articles/${article.id}/trash`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        setArticles((prev) => prev.filter((item) => item.id !== article.id));
        setUndoTarget({ id: article.id, title: article.title });
        router.refresh();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleUndoTrash() {
    if (!undoTarget) return;
    const targetId = undoTarget.id;
    setBusyId(targetId);
    try {
      const res = await fetch(`/api/admin/articles/${targetId}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const data = (await res.json()) as { article: ArticleRecord };
        setArticles((prev) => [data.article, ...prev]);
        setUndoTarget(null);
        router.refresh();
      }
    } finally {
      setBusyId(null);
    }
  }

  const todayFormatted = formatAppDate(Date.now(), locale);

  const featuredCount = articles.filter(
    (a) =>
      a.is_featured === 1 &&
      a.status === 'published' &&
      a.visibility === 'public'
  ).length;

  async function toggleFavorite(article: ArticleRecord) {
    const next = !favoriteIds.has(article.id);
    setBusyId(article.id);
    setActionError(null);
    try {
      const res = await fetch(`/api/favorites/${article.id}`, {
        method: next ? 'PUT' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setActionError(data?.error?.message ?? `HTTP ${res.status}`);
        return;
      }
      setFavoriteIds((prev) => {
        const copy = new Set(prev);
        if (next) copy.add(article.id);
        else copy.delete(article.id);
        return copy;
      });
    } finally {
      setBusyId(null);
    }
  }

  async function toggleFeatured(article: ArticleRecord) {
    const next = article.is_featured !== 1;
    setBusyId(article.id);
    setActionError(null);
    try {
      const res = await fetch(`/api/admin/articles/${article.id}/featured`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ featured: next }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setActionError(data?.error?.message ?? `HTTP ${res.status}`);
        return;
      }
      setArticles((prev) =>
        prev.map((a) =>
          a.id === article.id ? { ...a, is_featured: next ? 1 : 0 } : a
        )
      );
      router.refresh();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-10 w-full">
      <AdminSubNav
        activeTab="desk"
        locale={locale}
        trashCount={summary.trashCount}
      />

      {/* Desk Header */}
      <div className="border-b border-[var(--border)] pb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {t('deskTitle')}
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            {t('deskSubtitle')}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs text-[var(--text-muted)] font-mono">
            {todayFormatted}
          </span>
          <Link
            href="/admin/articles/new"
            className="px-4 py-2 text-sm font-medium rounded-[4px] bg-[var(--accent)] text-white hover:opacity-90 transition-opacity"
          >
            {t('newArticle')}
          </Link>
        </div>
      </div>

      {/* Undo Trash Toast */}
      {undoTarget && (
        <div
          role="status"
          aria-live="polite"
          className="p-3.5 border border-[var(--accent)] rounded-[4px] bg-[var(--surface)] flex items-center justify-between gap-4 text-sm"
        >
          <span>
            {t('undoTrashToast')} ({undoTarget.title})
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleUndoTrash}
              className="px-3 py-1 text-xs font-semibold rounded-[4px] bg-[var(--accent)] text-white cursor-pointer"
            >
              {t('undoBtn')}
            </button>
            <button
              type="button"
              onClick={() => setUndoTarget(null)}
              className="px-2 py-1 text-xs text-[var(--text-muted)] cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Archive in One Line */}
      <section className="space-y-2.5">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          {t('archiveSummaryTitle')}
        </h2>
        <div className="p-4 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] text-sm font-medium">
          {t('archiveSummaryDynamic', {
            published: formatAppNumber(summary.published, locale),
            drafts: formatAppNumber(summary.drafts, locale),
            privateCount: formatAppNumber(summary.privateCount, locale),
            unlistedCount: formatAppNumber(summary.unlistedCount, locale),
            workingCopies: formatAppNumber(summary.workingCopiesCount, locale),
            trashCount: formatAppNumber(summary.trashCount, locale),
          })}
        </div>
      </section>

      {/* Filter Bar & Workspace Articles Table */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center gap-3 p-3.5 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] text-xs">
          <div className="n8n-search-shell flex-1 min-w-[240px] !py-1.5 !px-3.5">
            <svg
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="text-[var(--text-muted)] shrink-0"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              type="search"
              dir="auto"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('searchWorkspacePlaceholder')}
              className="n8n-search-input flex-1 text-sm text-[var(--text)] placeholder:text-[var(--text-muted)]"
            />
            {searchQuery.length > 0 && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="w-5 h-5 rounded-full inline-flex items-center justify-center text-xs text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--text)] cursor-pointer"
              >
                ✕
              </button>
            )}
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
          >
            <option value="">{t('filterAllStatuses')}</option>
            <option value="draft">{t('filterDraft')}</option>
            <option value="published">{t('filterPublished')}</option>
          </select>

          <select
            value={visFilter}
            onChange={(e) => setVisFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
          >
            <option value="">{t('filterAllVisibilities')}</option>
            <option value="public">{t('filterPublic')}</option>
            <option value="private">{t('filterPrivate')}</option>
            <option value="unlisted">{t('filterUnlisted')}</option>
          </select>

          <label className="flex items-center gap-1.5 cursor-pointer px-2 py-1">
            <input
              type="checkbox"
              checked={wcOnly}
              onChange={(e) => setWcOnly(e.target.checked)}
            />
            <span>{t('filterWorkingCopiesOnly')}</span>
          </label>

          <label className="flex items-center gap-1.5 cursor-pointer px-2 py-1">
            <input
              type="checkbox"
              checked={featuredOnly}
              onChange={(e) => setFeaturedOnly(e.target.checked)}
            />
            <span>{t('filterFeaturedOnly')}</span>
          </label>

          <label className="flex items-center gap-1.5 cursor-pointer px-2 py-1">
            <input
              type="checkbox"
              checked={favOnly}
              onChange={(e) => setFavOnly(e.target.checked)}
            />
            <span>{t('filterFavoritesOnly')}</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)]">
          <span className="font-mono">
            {t('featuredCounter', {
              count: formatAppNumber(featuredCount, locale),
              max: formatAppNumber(3, locale),
            })}
          </span>
          {actionError && (
            <span role="alert" className="text-[var(--danger)]">
              {actionError}
            </span>
          )}
        </div>

        <div className="border border-[var(--border)] rounded-[4px] divide-y divide-[var(--border)]">
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-sm text-[var(--text-muted)]">
              {t('emptyWorkspace')}
            </div>
          ) : (
            filtered.map((art) => {
              const catName =
                locale === 'ar'
                  ? art.category_name_ar
                  : art.category_name_en;

              return (
                <div
                  key={art.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[var(--surface)] transition-colors"
                >
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/admin/articles/${art.id}`}
                        dir="auto"
                        className="text-base font-semibold hover:text-[var(--accent)] transition-colors truncate"
                      >
                        {art.working_copy ? art.working_copy.title : art.title}
                      </Link>

                      {/* Status badge (text + icon, never color alone) */}
                      <span className="px-2 py-0.5 text-xs rounded border border-[var(--border)] bg-[var(--bg)] font-medium">
                        {art.status === 'published'
                          ? `● ${t('badgePublished')}`
                          : `○ ${t('badgeDraft')}`}
                      </span>

                      {/* Visibility badge */}
                      <span className="px-2 py-0.5 text-xs rounded border border-[var(--border)] bg-[var(--bg)]">
                        {art.visibility === 'public'
                          ? `🌐 ${t('badgePublic')}`
                          : art.visibility === 'unlisted'
                            ? `🔗 ${t('badgeUnlisted')}`
                            : `🔒 ${t('badgePrivate')}`}
                      </span>

                      {art.is_featured === 1 && (
                        <span className="px-2 py-0.5 text-xs rounded border border-[var(--accent)] text-[var(--accent)] font-medium">
                          {t('badgeFeatured')}
                        </span>
                      )}

                      {art.working_copy && (
                        <span className="px-2 py-0.5 text-xs rounded border border-[var(--accent)] bg-[var(--bg)] text-[var(--accent)] font-medium">
                          ✎ {t('badgeWorkingCopy')}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)] font-mono">
                      <span dir="ltr">/{art.slug}</span>
                      <span>·</span>
                      <span className="font-sans">
                        {t('versionBadge', {
                          version: formatAppNumber(art.version, locale),
                        })}
                      </span>
                      {catName && (
                        <>
                          <span>·</span>
                          <span className="font-sans">{catName}</span>
                        </>
                      )}
                      <span>·</span>
                      <span>
                        {formatAppDate(art.content_updated_at, locale)}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs shrink-0">
                    <Link
                      href={`/admin/articles/${art.id}`}
                      className="px-3 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] font-medium"
                    >
                      {t('actionEdit')}
                    </Link>
                    <Link
                      href={`/admin/articles/${art.id}/revisions`}
                      className="px-2.5 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:text-[var(--text)]"
                    >
                      {t('actionRevisions')}
                    </Link>
                    <a
                      href={`/api/admin/articles/${art.id}/export.md`}
                      download
                      className="px-2.5 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:text-[var(--text)]"
                    >
                      ⬇ .md
                    </a>
                    <button
                      type="button"
                      disabled={busyId === art.id}
                      onClick={() => toggleFavorite(art)}
                      aria-pressed={favoriteIds.has(art.id)}
                      className={`px-2.5 py-1.5 rounded-[4px] border cursor-pointer disabled:opacity-50 ${
                        favoriteIds.has(art.id)
                          ? 'border-[var(--accent)] text-[var(--accent)] bg-[var(--bg)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {favoriteIds.has(art.id)
                        ? t('actionUnfavorite')
                        : t('actionFavorite')}
                    </button>
                    <button
                      type="button"
                      disabled={
                        busyId === art.id ||
                        (art.is_featured !== 1 &&
                          (art.status !== 'published' ||
                            art.visibility !== 'public'))
                      }
                      title={
                        art.is_featured !== 1 &&
                        (art.status !== 'published' ||
                          art.visibility !== 'public')
                          ? t('featureOnlyPublic')
                          : undefined
                      }
                      onClick={() => toggleFeatured(art)}
                      aria-pressed={art.is_featured === 1}
                      className={`px-2.5 py-1.5 rounded-[4px] border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        art.is_featured === 1
                          ? 'border-[var(--accent)] text-[var(--accent)] bg-[var(--bg)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {art.is_featured === 1
                        ? t('actionUnfeature')
                        : t('actionFeature')}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === art.id}
                      onClick={() => handleTrash(art)}
                      className="px-2.5 py-1.5 rounded-[4px] border border-[var(--border)] text-[var(--danger)] cursor-pointer hover:bg-[var(--bg)] disabled:opacity-50"
                    >
                      {t('actionTrash')}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Safety Footer Summary */}
      <section className="space-y-3 pt-4 border-t border-[var(--border)]">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            {t('safetyTitle')}
          </h2>
          <Link
            href="/admin/devices"
            className="text-xs font-medium text-[var(--accent)] hover:underline"
          >
            {t('manageDevicesLink')}
          </Link>
        </div>
        <ul className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-[4px] text-xs">
          <li className="p-3.5 flex items-center justify-between gap-4">
            <span>{t('dbConnectionRule')}</span>
            <span className="text-[var(--success)]">
              {t('dbConnectionBadge', {
                count: formatAppNumber(safetyInfo.settingsCount, locale),
              })}
            </span>
          </li>
          <li className="p-3.5 flex items-center justify-between gap-4">
            <span>{t('singleAdminRule')}</span>
            <span className="text-[var(--success)]">
              {t('singleAdminBadge', {
                devices: formatAppNumber(safetyInfo.activeDevicesCount, locale),
                codes: formatAppNumber(safetyInfo.remainingCodesCount, locale),
              })}
            </span>
          </li>
          <li className="p-3.5 flex items-center justify-between gap-4">
            <span>{t('ftsRuleLabel')}</span>
            <span className="text-[var(--success)]">
              {t('ftsRuleBadge', {
                version: safetyInfo.sqliteVersion,
                mode: safetyInfo.journalMode.toUpperCase(),
              })}
            </span>
          </li>
        </ul>
      </section>
    </div>
  );
}
