'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  formatAppDate,
  formatAppNumber,
  formatReadTimeLabel,
  formatResultsCountLabel,
  type AppLocale,
} from '@/lib/i18n/config';
import type {
  HighlightSegment,
  SearchResponse,
  SearchSortOption,
  TagWithCount,
} from '@/lib/search/query';
import type { CategoryWithCount } from '@/lib/services/reading';
import {
  FilterSelect,
  type FilterSelectOption,
} from '@/components/ui/FilterSelect';

interface Props {
  locale: AppLocale;
  initialResult: SearchResponse;
  categories: CategoryWithCount[];
  tags: TagWithCount[];
}

const FIELD_LABEL_ROW_CLASS =
  'min-h-5 flex items-center justify-between gap-2';

const FIELD_LABEL_CLASS =
  'block text-xs font-medium text-[var(--text-muted)]';

const FIELD_CONTROL_CLASS =
  'w-full h-10 px-3 text-sm text-[var(--text)] rounded-[6px] bg-[var(--surface)] border border-transparent transition-[background-color,border-color,box-shadow] duration-150 hover:bg-[var(--surface-hover)] hover:border-[var(--border)] focus:bg-[var(--bg)] focus:border-[var(--accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/25';

const PAGINATION_BTN_CLASS =
  'min-h-[36px] px-3.5 py-1.5 text-[13px] rounded-[6px] border border-[var(--border)] bg-[var(--surface)]/70 transition-colors duration-150 cursor-pointer hover:bg-[var(--surface-hover)] hover:border-[var(--accent)]/50 disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:bg-[var(--surface)]/70 disabled:hover:border-[var(--border)]';

function renderHighlightedSegments(segments: HighlightSegment[], fallback: string) {
  if (!segments || segments.length === 0) {
    return <>{fallback}</>;
  }
  return (
    <>
      {segments.map((seg, idx) =>
        seg.match ? (
          <mark
            key={idx}
            className="bg-[var(--mark)] text-inherit px-0.5 rounded-[2px]"
          >
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={idx}>{seg.text}</React.Fragment>
        )
      )}
    </>
  );
}

export function SearchClient({
  locale,
  initialResult,
  categories,
  tags,
}: Props) {
  const t = useTranslations('search');
  const tHome = useTranslations('home');
  const tReading = useTranslations('reading');
  const router = useRouter();

  const [query, setQuery] = useState(initialResult.query);
  const [selectedCategory, setSelectedCategory] = useState<string>(
    initialResult.appliedFilters.category ?? ''
  );
  const [selectedTags, setSelectedTags] = useState<string[]>(
    initialResult.appliedFilters.tags
  );
  const [fromDate, setFromDate] = useState<string>(
    initialResult.appliedFilters.from ?? ''
  );
  const [toDate, setToDate] = useState<string>(
    initialResult.appliedFilters.to ?? ''
  );
  const [sort, setSort] = useState<SearchSortOption>(
    initialResult.effectiveSort
  );
  const [page, setPage] = useState<number>(initialResult.page);

  const [result, setResult] = useState<SearchResponse>(initialResult);
  const [loading, setLoading] = useState(false);
  const [shouldScrollTop, setShouldScrollTop] = useState(false);

  const isFirstMount = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const isCmdK = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k';
      const isSlash =
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA' &&
        document.activeElement?.tagName !== 'SELECT' &&
        document.activeElement?.getAttribute('aria-expanded') !== 'true' &&
        !document.activeElement?.getAttribute('contenteditable');

      if (isCmdK || isSlash) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Sync when navigating cleanly via Next.js server props
  useEffect(() => {
    setResult(initialResult);
    setQuery(initialResult.query);
    setSelectedCategory(initialResult.appliedFilters.category ?? '');
    setSelectedTags(initialResult.appliedFilters.tags);
    setFromDate(initialResult.appliedFilters.from ?? '');
    setToDate(initialResult.appliedFilters.to ?? '');
    setSort(initialResult.effectiveSort);
    setPage(initialResult.page);
  }, [initialResult]);

  useEffect(() => {
    if (shouldScrollTop) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      setShouldScrollTop(false);
    }
  }, [shouldScrollTop, result]);

  function buildSearchUrlParams(overrides?: {
    q?: string;
    category?: string;
    tags?: string[];
    from?: string;
    to?: string;
    sort?: SearchSortOption;
    page?: number;
  }): URLSearchParams {
    const qVal = (overrides?.q ?? query).trim();
    const catVal = overrides?.category !== undefined ? overrides.category : selectedCategory;
    const tagsVal = overrides?.tags !== undefined ? overrides.tags : selectedTags;
    const fromVal = overrides?.from !== undefined ? overrides.from : fromDate;
    const toVal = overrides?.to !== undefined ? overrides.to : toDate;
    const sortVal = overrides?.sort !== undefined ? overrides.sort : sort;
    const pageVal = overrides?.page !== undefined ? overrides.page : page;

    const sp = new URLSearchParams();
    if (qVal) sp.set('q', qVal);
    if (catVal) sp.set('category', catVal);
    for (const tg of tagsVal) {
      if (tg) sp.append('tags', tg);
    }
    if (fromVal) sp.set('from', fromVal);
    if (toVal) sp.set('to', toVal);
    if (sortVal && !(sortVal === 'relevance' && qVal) && !(sortVal === 'newest' && !qVal)) {
      sp.set('sort', sortVal);
    } else if (sortVal === 'relevance' && qVal) {
      sp.set('sort', 'relevance');
    }
    if (pageVal > 1) sp.set('page', String(pageVal));
    return sp;
  }

  async function executeSearch(
    paramsOverride?: Parameters<typeof buildSearchUrlParams>[0],
    pushHistory = false,
    scrollToTop = false
  ) {
    const sp = buildSearchUrlParams(paramsOverride);
    const qs = sp.toString();
    const nextUrl = qs ? `/search?${qs}` : '/search';

    if (pushHistory) {
      router.push(nextUrl, { scroll: false });
    } else {
      router.replace(nextUrl, { scroll: false });
    }

    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    try {
      const apiRes = await fetch(`/api/search${qs ? `?${qs}` : ''}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (apiRes.ok) {
        const data = (await apiRes.json()) as SearchResponse & { ok: boolean };
        setResult(data);
        if (scrollToTop) {
          setShouldScrollTop(true);
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        // fallback gracefully if offline
      }
    } finally {
      setLoading(false);
    }
  }

  // 250ms as-you-type enhancement on query changes
  useEffect(() => {
    if (isFirstMount.current) {
      isFirstMount.current = false;
      return;
    }

    const timer = setTimeout(() => {
      const nextSort =
        query.trim() && sort === 'newest' && !initialResult.query
          ? 'relevance'
          : !query.trim() && sort === 'relevance'
            ? 'newest'
            : sort;
      setPage(1);
      setSort(nextSort);
      void executeSearch({ q: query, page: 1, sort: nextSort }, false);
    }, 250);

    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    const nextSort =
      query.trim() && sort === 'newest' && !result.query
        ? 'relevance'
        : !query.trim() && sort === 'relevance'
          ? 'newest'
          : sort;
    setPage(1);
    setSort(nextSort);
    void executeSearch({ q: query, page: 1, sort: nextSort }, true);
  }

  function handleToggleTag(tagSlug: string) {
    const nextTags = selectedTags.includes(tagSlug)
      ? selectedTags.filter((s) => s !== tagSlug)
      : [...selectedTags, tagSlug];
    setSelectedTags(nextTags);
    setPage(1);
    void executeSearch({ tags: nextTags, page: 1 }, true);
  }

  function handleClearAll() {
    setQuery('');
    setSelectedCategory('');
    setSelectedTags([]);
    setFromDate('');
    setToDate('');
    setSort('newest');
    setPage(1);
    void executeSearch(
      {
        q: '',
        category: '',
        tags: [],
        from: '',
        to: '',
        sort: 'newest',
        page: 1,
      },
      true
    );
  }

  const hasActiveFilters =
    Boolean(query.trim()) ||
    Boolean(selectedCategory) ||
    selectedTags.length > 0 ||
    Boolean(fromDate) ||
    Boolean(toDate);

  const selectedCatObj = categories.find((c) => c.slug === selectedCategory);
  const selectedTagObjs = selectedTags
    .map((slug) => tags.find((tg) => tg.slug === slug))
    .filter((tg): tg is TagWithCount => Boolean(tg));

  const categoryOptions: FilterSelectOption<string>[] = [
    { value: '', label: t('allCategories') },
    ...categories.map((c) => ({
      value: c.slug,
      label: `${locale === 'ar' ? c.name_ar : c.name_en} (${formatAppNumber(c.article_count, locale)})`,
    })),
  ];

  const sortOptions: FilterSelectOption<SearchSortOption>[] = [
    ...(query.trim()
      ? [{ value: 'relevance' as const, label: t('sortRelevance') }]
      : []),
    { value: 'newest', label: t('sortNewest') },
    { value: 'oldest', label: t('sortOldest') },
    { value: 'updated', label: t('sortUpdated') },
  ];

  return (
    <div className="space-y-8 w-full">
      <header className="border-b border-[var(--border)] pb-6 space-y-2">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">
          {t('title')}
        </h1>
        <p className="text-sm text-[var(--text-muted)] leading-relaxed">
          {t('subtitle')}
        </p>
      </header>

      {/* Search Form & Filter Controls */}
      <section className="space-y-4">
        <form
          onSubmit={handleFormSubmit}
          role="search"
          className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3"
        >
          <div className="n8n-search-shell flex-1">
            <svg
              aria-hidden="true"
              width="19"
              height="19"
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
              ref={searchInputRef}
              type="search"
              dir="auto"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('inputPlaceholder')}
              aria-label={t('title')}
              className="n8n-search-input flex-1 text-[15px] text-[var(--text)] placeholder:text-[var(--text-muted)]"
            />

            {query.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setPage(1);
                  void executeSearch({ q: '', page: 1 }, true);
                }}
                aria-label={t('clearAll')}
                className="w-6 h-6 rounded-full inline-flex items-center justify-center text-xs text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--text)] cursor-pointer transition-colors"
              >
                ✕
              </button>
            )}

            <kbd dir="ltr" className="n8n-search-kbd hidden sm:inline-flex">
              /
            </kbd>
          </div>

          <button
            type="submit"
            className="min-h-[44px] px-6 py-2.5 text-sm font-semibold rounded-full bg-[var(--accent)] text-white cursor-pointer hover:opacity-90 shrink-0 shadow-2xs transition-opacity duration-150"
          >
            {t('searchBtn')}
          </button>
        </form>

        {/* Faceted Discovery & Filter Controls */}
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {/* Category Filter */}
            <div className="flex flex-col gap-1.5">
              <div className={FIELD_LABEL_ROW_CLASS}>
                <label
                  id="search-filter-category-label"
                  htmlFor="search-filter-category"
                  className={FIELD_LABEL_CLASS}
                >
                  {t('filterCategory')}
                </label>
              </div>
              <FilterSelect
                id="search-filter-category"
                labelId="search-filter-category-label"
                value={selectedCategory}
                options={categoryOptions}
                onChange={(nextCat) => {
                  setSelectedCategory(nextCat);
                  setPage(1);
                  void executeSearch({ category: nextCat, page: 1 }, true);
                }}
                triggerClassName={FIELD_CONTROL_CLASS}
              />
            </div>

            {/* Sort Order */}
            <div className="flex flex-col gap-1.5">
              <div className={FIELD_LABEL_ROW_CLASS}>
                <label
                  id="search-filter-sort-label"
                  htmlFor="search-filter-sort"
                  className={FIELD_LABEL_CLASS}
                >
                  {t('sortLabel')}
                </label>
              </div>
              <FilterSelect
                id="search-filter-sort"
                labelId="search-filter-sort-label"
                value={sort}
                options={sortOptions}
                onChange={(nextSort) => {
                  setSort(nextSort);
                  setPage(1);
                  void executeSearch({ sort: nextSort, page: 1 }, true);
                }}
                triggerClassName={FIELD_CONTROL_CLASS}
              />
            </div>

            {/* Date Range From */}
            <div className="flex flex-col gap-1.5">
              <div className={FIELD_LABEL_ROW_CLASS}>
                <label htmlFor="search-filter-from" className={FIELD_LABEL_CLASS}>
                  {t('filterFrom')}
                </label>
                {fromDate && (
                  <button
                    type="button"
                    onClick={() => {
                      setFromDate('');
                      setPage(1);
                      void executeSearch({ from: '', page: 1 }, true);
                    }}
                    aria-label={t('clearAll')}
                    className="text-xs leading-none text-[var(--text-muted)] hover:text-[var(--accent)] cursor-pointer px-1 rounded transition-colors"
                  >
                    ✕
                  </button>
                )}
              </div>
              <input
                id="search-filter-from"
                type="date"
                lang={locale}
                value={fromDate}
                onChange={(e) => {
                  const val = e.target.value;
                  setFromDate(val);
                  setPage(1);
                  void executeSearch({ from: val, page: 1 }, true);
                }}
                className={`${FIELD_CONTROL_CLASS} tabular-nums`}
              />
            </div>

            {/* Date Range To */}
            <div className="flex flex-col gap-1.5">
              <div className={FIELD_LABEL_ROW_CLASS}>
                <label htmlFor="search-filter-to" className={FIELD_LABEL_CLASS}>
                  {t('filterTo')}
                </label>
                {toDate && (
                  <button
                    type="button"
                    onClick={() => {
                      setToDate('');
                      setPage(1);
                      void executeSearch({ to: '', page: 1 }, true);
                    }}
                    aria-label={t('clearAll')}
                    className="text-xs leading-none text-[var(--text-muted)] hover:text-[var(--accent)] cursor-pointer px-1 rounded transition-colors"
                  >
                    ✕
                  </button>
                )}
              </div>
              <input
                id="search-filter-to"
                type="date"
                lang={locale}
                value={toDate}
                onChange={(e) => {
                  const val = e.target.value;
                  setToDate(val);
                  setPage(1);
                  void executeSearch({ to: val, page: 1 }, true);
                }}
                className={`${FIELD_CONTROL_CLASS} tabular-nums`}
              />
            </div>
          </div>

          {/* Tag Discovery Chips (AND semantics, clean label presentation without #) */}
          {tags.length > 0 && (
            <div className="flex flex-col gap-2.5">
              <span className={FIELD_LABEL_CLASS}>{t('filterTags')}</span>
              <div className="flex flex-wrap items-center gap-2">
                {tags.slice(0, 30).map((tg) => {
                  const active = selectedTags.includes(tg.slug);
                  return (
                    <button
                      key={tg.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleToggleTag(tg.slug)}
                      className={`min-h-[34px] max-w-full px-3 py-1.5 text-[13px] rounded-[6px] border cursor-pointer transition-[background-color,border-color,color] duration-150 inline-flex items-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent)]/12 text-[var(--accent)] font-semibold'
                          : 'border-transparent bg-[var(--surface)]/75 text-[var(--text)] hover:bg-[var(--surface-hover)] hover:text-[var(--accent)]'
                      }`}
                    >
                      {active && (
                        <svg
                          aria-hidden="true"
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className="shrink-0"
                        >
                          <path d="M20 6 9 17l-5-5" />
                        </svg>
                      )}
                      <bdi className="truncate font-medium">{tg.name}</bdi>
                      <span
                        className={`text-[11px] tabular-nums leading-none shrink-0 transition-colors duration-150 ${
                          active
                            ? 'text-[var(--accent)] font-semibold'
                            : 'text-[var(--text-muted)]'
                        }`}
                      >
                        {formatAppNumber(tg.article_count, locale)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Active Filter Chips & Result Count */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-3 border-t border-[var(--border)]">
          <div className="flex flex-wrap items-center gap-2">
            {selectedCatObj && (
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory('');
                  setPage(1);
                  void executeSearch({ category: '', page: 1 }, true);
                }}
                className="min-h-[28px] px-2.5 py-1 text-xs rounded-[6px] bg-[var(--accent)]/10 text-[var(--accent)] font-medium hover:bg-[var(--accent)]/18 transition-colors duration-150 cursor-pointer inline-flex items-center gap-1.5"
              >
                <span>
                  {locale === 'ar'
                    ? selectedCatObj.name_ar
                    : selectedCatObj.name_en}
                </span>
                <span aria-hidden="true">✕</span>
              </button>
            )}

            {selectedTagObjs.map((tg) => (
              <button
                key={tg.id}
                type="button"
                onClick={() => handleToggleTag(tg.slug)}
                className="min-h-[28px] px-2.5 py-1 text-xs rounded-[6px] bg-[var(--accent)]/10 text-[var(--accent)] font-medium hover:bg-[var(--accent)]/18 transition-colors duration-150 cursor-pointer inline-flex items-center gap-1.5"
              >
                <bdi>{tg.name}</bdi>
                <span aria-hidden="true">✕</span>
              </button>
            ))}

            {(fromDate || toDate) && (
              <button
                type="button"
                onClick={() => {
                  setFromDate('');
                  setToDate('');
                  setPage(1);
                  void executeSearch({ from: '', to: '', page: 1 }, true);
                }}
                className="min-h-[28px] px-2.5 py-1 text-xs rounded-[6px] bg-[var(--accent)]/10 text-[var(--accent)] font-medium tabular-nums hover:bg-[var(--accent)]/18 transition-colors duration-150 cursor-pointer inline-flex items-center gap-1.5"
              >
                <bdi dir="ltr">
                  {fromDate || '…'} — {toDate || '…'}
                </bdi>
                <span aria-hidden="true">✕</span>
              </button>
            )}

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleClearAll}
                className="min-h-[28px] px-2 py-1 text-xs rounded-[6px] text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--surface)] transition-colors duration-150 cursor-pointer"
              >
                {t('clearAll')}
              </button>
            )}
          </div>

          <span
            aria-live="polite"
            className="text-[13px] font-medium text-[var(--text-muted)] tabular-nums ms-auto"
          >
            {loading
              ? '...'
              : formatResultsCountLabel(result.total, locale)}
          </span>
        </div>
      </section>

      {/* Results List or Empty State */}
      {result.items.length === 0 ? (
        <section className="p-6 sm:p-8 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-5">
          <div className="space-y-2">
            <h2 className="text-lg font-semibold">{t('noResultsTitle')}</h2>
            <p className="text-sm text-[var(--text-muted)]">
              {t('noResultsText')}
            </p>
            {hasActiveFilters && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={handleClearAll}
                  className="px-4 py-2 text-xs font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer hover:opacity-90"
                >
                  {t('clearFiltersBtn')}
                </button>
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-[var(--border)] space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {t('tipsTitle')}
            </h3>
            <ul className="space-y-1.5 text-xs text-[var(--text-muted)] list-disc ps-5 leading-relaxed">
              <li>{t('tipDiacritics')}</li>
              <li>{t('tipClitics')}</li>
              <li>{t('tipNumbers')}</li>
              <li>{t('tipQuotes')}</li>
              <li>{t('tipTech')}</li>
            </ul>
          </div>
        </section>
      ) : (
        <section className="space-y-6">
          <div className="divide-y divide-[var(--border)] border-t border-b border-[var(--border)]">
            {result.items.map((art) => {
              const catName =
                locale === 'ar' ? art.category_name_ar : art.category_name_en;

              return (
                <article key={art.id} className="py-5 space-y-2">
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
                      {renderHighlightedSegments(art.titleSegments, art.title)}
                    </Link>
                  </h2>

                  {art.snippetSegments.length > 0 && (
                    <p
                      dir="auto"
                      className="text-sm text-[var(--text-muted)] leading-relaxed"
                    >
                      {renderHighlightedSegments(
                        art.snippetSegments,
                        art.excerpt
                      )}
                    </p>
                  )}

                  {art.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1 text-[11px] text-[var(--text-muted)]">
                      {art.tags.map((tg) => (
                        <Link
                          key={tg.id}
                          href={`/tags/${tg.slug}`}
                          className="px-2.5 py-0.5 rounded-[6px] bg-[var(--surface)]/80 hover:bg-[var(--surface-hover)] hover:text-[var(--accent)] transition-colors duration-150"
                        >
                          <bdi>{tg.name}</bdi>
                        </Link>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>

          {/* Pagination */}
          {result.totalPages > 1 && (
            <nav
              aria-label="Search pagination"
              className="flex items-center justify-between gap-4 pt-2 text-[13px]"
            >
              <button
                type="button"
                disabled={result.page <= 1}
                onClick={() => {
                  const prevPage = Math.max(1, result.page - 1);
                  setPage(prevPage);
                  void executeSearch({ page: prevPage }, true, true);
                }}
                className={PAGINATION_BTN_CLASS}
              >
                {locale === 'ar' ? '→' : '←'} {t('prevPage')}
              </button>

              <span className="text-[var(--text-muted)] font-medium tabular-nums">
                {t('pageOf', {
                  page: formatAppNumber(result.page, locale),
                  total: formatAppNumber(result.totalPages, locale),
                })}
              </span>

              <button
                type="button"
                disabled={result.page >= result.totalPages}
                onClick={() => {
                  const nextPage = Math.min(result.totalPages, result.page + 1);
                  setPage(nextPage);
                  void executeSearch({ page: nextPage }, true, true);
                }}
                className={PAGINATION_BTN_CLASS}
              >
                {t('nextPage')} {locale === 'ar' ? '←' : '→'}
              </button>
            </nav>
          )}
        </section>
      )}
    </div>
  );
}
