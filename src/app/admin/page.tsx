import React from 'react';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getActiveLocale } from '@/lib/i18n/request';
import { getReadDb, runMigrations, verifyDatabaseSetup } from '@/lib/db';
import { getViewerContext } from '@/lib/auth/session';
import { isBootstrapNeeded } from '@/lib/services/devices';
import {
  getDeskSummary,
  listWorkspaceArticles,
} from '@/lib/services/articles';
import { AdminWorkspaceClient } from './AdminWorkspaceClient';
import { listFavoriteArticleIds } from '@/lib/services/favorites';

export const dynamic = 'force-dynamic';

export default async function AdminDeskPage() {
  runMigrations();
  const ctx = await getViewerContext();
  const locale = await getActiveLocale();
  const t = await getTranslations('admin');

  if (ctx.role === 'recovery') {
    redirect('/auth/recover');
  }

  if (ctx.role === 'anonymous') {
    if (isBootstrapNeeded()) {
      redirect('/auth/bootstrap');
    }
    notFound();
  }

  if (ctx.role === 'reader') {
    return (
      <div className="max-w-xl mx-auto p-6 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-3">
        <h1 className="text-lg font-semibold text-[var(--accent)]">
          {t('readerForbiddenTitle')}
        </h1>
        <p className="text-sm text-[var(--text-muted)] leading-relaxed">
          {t('readerForbiddenText')}
        </p>
      </div>
    );
  }

  const report = verifyDatabaseSetup();
  const { sqlite: readOnlySqlite } = getReadDb();

  const settingsCountRow = readOnlySqlite
    .prepare('SELECT COUNT(*) AS count FROM settings')
    .get() as { count: number };

  const activeDevicesRow = readOnlySqlite
    .prepare(
      'SELECT COUNT(*) AS count FROM authenticators WHERE revoked_at IS NULL'
    )
    .get() as { count: number };

  const remainingCodesRow = readOnlySqlite
    .prepare(
      'SELECT COUNT(*) AS count FROM recovery_codes WHERE used_at IS NULL'
    )
    .get() as { count: number };

  const articles = listWorkspaceArticles(ctx);
  const favoriteIds = listFavoriteArticleIds(ctx);
  const summary = getDeskSummary(ctx);

  return (
    <AdminWorkspaceClient
      locale={locale}
      initialArticles={articles}
      initialFavoriteIds={favoriteIds}
      summary={summary}
      safetyInfo={{
        sqliteVersion: report.sqliteVersion,
        journalMode: report.journalMode,
        settingsCount: settingsCountRow.count,
        activeDevicesCount: activeDevicesRow.count,
        remainingCodesCount: remainingCodesRow.count,
      }}
    />
  );
}
