import React from 'react';
import { getTranslations } from 'next-intl/server';
import { getViewerContext } from '@/lib/auth/session';
import { RecoverClient } from './RecoverClient';

export const dynamic = 'force-dynamic';

export default async function RecoverPage() {
  const t = await getTranslations('auth');
  const ctx = await getViewerContext();

  return (
    <div className="max-w-lg mx-auto space-y-6">
      <div className="border-b border-[var(--border)] pb-5 space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          {t('recoverTitle')}
        </h1>
        <p className="text-sm text-[var(--text-muted)] leading-relaxed">
          {t('recoverSubtitle')}
        </p>
      </div>

      <RecoverClient isRecoverySessionActive={ctx.role === 'recovery'} />
    </div>
  );
}
