import React from 'react';
import { notFound, redirect } from 'next/navigation';
import { getActiveLocale } from '@/lib/i18n/request';
import { runMigrations } from '@/lib/db';
import { getViewerContext } from '@/lib/auth/session';
import { isBootstrapNeeded } from '@/lib/services/devices';
import {
  listAdminCategoriesWithCounts,
  listAdminTagsWithCounts,
} from '@/lib/services/taxonomy';
import { TaxonomyClient } from './TaxonomyClient';

export const dynamic = 'force-dynamic';

export default async function AdminTaxonomyPage() {
  runMigrations();
  const ctx = await getViewerContext();
  const locale = await getActiveLocale();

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

  const categories = listAdminCategoriesWithCounts(ctx);
  const tags = listAdminTagsWithCounts(ctx);

  return (
    <TaxonomyClient
      locale={locale}
      initialCategories={categories}
      initialTags={tags}
    />
  );
}
