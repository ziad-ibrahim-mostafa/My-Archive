import React from 'react';
import { notFound, redirect } from 'next/navigation';
import { getActiveLocale } from '@/lib/i18n/request';
import { runMigrations } from '@/lib/db';
import { getViewerContext } from '@/lib/auth/session';
import { isBootstrapNeeded } from '@/lib/services/devices';
import { listAdminMediaAssets } from '@/lib/services/media';
import { MediaClient } from './MediaClient';

export const dynamic = 'force-dynamic';

export default async function AdminMediaPage() {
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

  const { items, summary } = listAdminMediaAssets(ctx);

  return (
    <MediaClient
      locale={locale}
      initialItems={items}
      initialSummary={summary}
    />
  );
}
