import React from 'react';
import type { Metadata } from 'next';
import { getActiveLocale } from '@/lib/i18n/request';
import { runMigrations } from '@/lib/db';
import { getViewerContext } from '@/lib/auth/session';
import {
  listVisibleCategories,
  listVisibleTags,
  searchArticles,
  type SearchSortOption,
} from '@/lib/search/query';
import { SearchClient } from './SearchClient';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: 'My Archive',
    robots: { index: false, follow: true },
  };
}

const VALID_SORTS = new Set<SearchSortOption>([
  'relevance',
  'newest',
  'oldest',
  'updated',
]);

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  runMigrations();
  const sp = await searchParams;
  const ctx = await getViewerContext();
  const locale = await getActiveLocale();

  const q = typeof sp.q === 'string' ? sp.q : '';
  const category = typeof sp.category === 'string' ? sp.category : undefined;

  const rawTags = sp.tags;
  const tagsList = (Array.isArray(rawTags) ? rawTags : rawTags ? [rawTags] : [])
    .flatMap((t) => t.split(','))
    .map((t) => t.trim())
    .filter(Boolean);

  const from = typeof sp.from === 'string' ? sp.from : undefined;
  const to = typeof sp.to === 'string' ? sp.to : undefined;
  const rawSort = typeof sp.sort === 'string' ? (sp.sort as SearchSortOption) : undefined;
  const sort = rawSort && VALID_SORTS.has(rawSort) ? rawSort : undefined;

  const parsedPage =
    typeof sp.page === 'string' ? Number.parseInt(sp.page, 10) : 1;
  const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;

  const initialResult = searchArticles(ctx, {
    q,
    category,
    tags: tagsList,
    from,
    to,
    sort,
    page,
    pageSize: 20,
  });

  const categories = listVisibleCategories(ctx);
  const tags = listVisibleTags(ctx);

  return (
    <SearchClient
      locale={locale}
      initialResult={initialResult}
      categories={categories}
      tags={tags}
    />
  );
}
