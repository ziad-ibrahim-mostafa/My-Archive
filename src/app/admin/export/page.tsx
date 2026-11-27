import React from 'react';
import { notFound, redirect } from 'next/navigation';
import { getActiveLocale } from '@/lib/i18n/request';
import { getViewerContext } from '@/lib/auth/session';
import { isBootstrapNeeded } from '@/lib/services/devices';
import { getSystemAndBackupStatus } from '@/lib/services/export';
import { ExportClient } from './ExportClient';

export const dynamic = 'force-dynamic';

export default async function AdminExportPage() {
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

  const initialStatus = getSystemAndBackupStatus(ctx);

  return (
    <ExportClient
      locale={locale}
      initialStatus={initialStatus}
    />
  );
}
