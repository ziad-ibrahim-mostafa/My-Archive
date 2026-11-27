import React from 'react';
import { notFound, redirect } from 'next/navigation';
import { getActiveLocale } from '@/lib/i18n/request';
import { getViewerContext } from '@/lib/auth/session';
import { isBootstrapNeeded } from '@/lib/services/devices';
import {
  getAdminArticleById,
  listAllCategories,
} from '@/lib/services/articles';
import { ArticleEditorClient } from './ArticleEditorClient';

export const dynamic = 'force-dynamic';

export default async function EditArticlePage({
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
  try {
    article = getAdminArticleById(ctx, id);
  } catch {
    notFound();
  }

  if (article.deleted_at !== null) {
    redirect('/admin/trash');
  }

  const categories = listAllCategories(ctx);

  return (
    <ArticleEditorClient
      locale={locale}
      initialArticle={article}
      initialCategories={categories}
    />
  );
}
