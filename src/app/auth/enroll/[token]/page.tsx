import React from 'react';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { validateEnrollmentToken } from '@/lib/services/devices';
import { EnrollClient } from './EnrollClient';

export const dynamic = 'force-dynamic';

export default async function EnrollTokenPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const t = await getTranslations('auth');

  let tokenInfo;
  try {
    tokenInfo = validateEnrollmentToken(token);
  } catch {
    notFound();
  }

  return (
    <div className="max-w-lg mx-auto space-y-6">
      <div className="border-b border-[var(--border)] pb-5 space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          {t('enrollTitle')}
        </h1>
      </div>

      <EnrollClient
        rawToken={token}
        purpose={tokenInfo.purpose}
        label={tokenInfo.label}
      />
    </div>
  );
}
