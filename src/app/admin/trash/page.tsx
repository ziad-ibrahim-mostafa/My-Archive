import React from 'react';
import { notFound, redirect } from 'next/navigation';
import { getActiveLocale } from '@/lib/i18n/request';
import { getViewerContext } from '@/lib/auth/session';
import { isBootstrapNeeded } from '@/lib/services/devices';
import { listTrashArticles } from '@/lib/services/articles';
import { TrashClient } from './TrashClient';

export const dynamic = 'force-dynamic';

export default async function AdminTrashPage() {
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

  const trash = listTrashArticles(ctx);

  return <TrashClient locale={locale} initialTrash={trash} />;
}
