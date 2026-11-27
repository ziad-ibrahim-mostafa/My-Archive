import React from 'react';
import { notFound, redirect } from 'next/navigation';
import { getActiveLocale } from '@/lib/i18n/request';
import { getViewerContext } from '@/lib/auth/session';
import {
  getDevicesOverview,
  isBootstrapNeeded,
} from '@/lib/services/devices';
import { DevicesClient } from './DevicesClient';

export const dynamic = 'force-dynamic';

export default async function AdminDevicesPage() {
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

  const overview = getDevicesOverview(ctx);

  return (
    <DevicesClient
      locale={locale}
      initialIsStepUpFresh={overview.isStepUpFresh}
      currentAuthenticatorId={overview.currentAuthenticatorId}
      initialDevices={overview.devices as never[]}
      initialRecoveryCodes={overview.recoveryCodes}
      recentRecoveryEvent={overview.recentRecoveryEvent}
      initialEvents={overview.events as never[]}
    />
  );
}
