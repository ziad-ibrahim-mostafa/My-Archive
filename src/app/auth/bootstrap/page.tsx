import React from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { isBootstrapNeeded } from '@/lib/services/devices';
import { BootstrapForm } from './BootstrapForm';

export const dynamic = 'force-dynamic';

export default async function BootstrapPage() {
  const t = await getTranslations('auth');
  const needed = isBootstrapNeeded();

  return (
    <div className="max-w-xl mx-auto space-y-6">
      <div className="border-b border-[var(--border)] pb-5 space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          {t('bootstrapTitle')}
        </h1>
        <p className="text-sm text-[var(--text-muted)] leading-relaxed">
          {t('bootstrapSubtitle')}
        </p>
      </div>

      {needed ? (
        <BootstrapForm />
      ) : (
        <div className="p-5 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-4">
          <p className="text-sm font-medium">{t('bootstrapDoneNotice')}</p>
          <div className="flex flex-wrap gap-3 text-sm">
            <Link
              href="/auth/login"
              className="px-3.5 py-2 rounded-[4px] bg-[var(--accent)] text-white font-medium"
            >
              {t('loginTitle')}
            </Link>
            <Link
              href="/auth/recover"
              className="px-3.5 py-2 rounded-[4px] border border-[var(--border)] bg-[var(--bg)]"
            >
              {t('recoverLink')}
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
