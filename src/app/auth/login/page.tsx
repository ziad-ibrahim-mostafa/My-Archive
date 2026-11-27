import React from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { isBootstrapNeeded } from '@/lib/services/devices';
import { LoginForm } from './LoginForm';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  const t = await getTranslations('auth');
  const needsBootstrap = isBootstrapNeeded();

  return (
    <div className="max-w-lg mx-auto space-y-6">
      <div className="border-b border-[var(--border)] pb-5 space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          {t('loginTitle')}
        </h1>
        <p className="text-sm text-[var(--text-muted)] leading-relaxed">
          {t('loginSubtitle')}
        </p>
      </div>

      <LoginForm />

      <div className="pt-2 flex flex-col gap-2.5 text-sm">
        {needsBootstrap && (
          <Link
            href="/auth/bootstrap"
            className="text-[var(--accent)] font-medium hover:underline"
          >
            {t('needBootstrapLink')}
          </Link>
        )}
        <Link
          href="/auth/recover"
          className="text-[var(--text-muted)] hover:text-[var(--text)] hover:underline"
        >
          {t('recoverLink')}
        </Link>
      </div>
    </div>
  );
}
