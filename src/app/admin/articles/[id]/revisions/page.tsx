import React from 'react';
import { notFound, redirect } from 'next/navigation';
import { getActiveLocale } from '@/lib/i18n/request';
import { getViewerContext } from '@/lib/auth/session';
import { isBootstrapNeeded } from '@/lib/services/devices';
import {
  getAdminArticleById,
  listArticleRevisions,
} from '@/lib/services/articles';
import { RevisionsClient } from './RevisionsClient';

export const dynamic = 'force-dynamic';

export default async function ArticleRevisionsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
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

  let article;
  let revisions;
  try {
    article = getAdminArticleById(ctx, id);
    revisions = listArticleRevisions(ctx, id);
  } catch {
    notFound();
  }

  return (
    <RevisionsClient
      locale={locale}
      article={article}
      initialRevisions={revisions}
    />
  );
}
