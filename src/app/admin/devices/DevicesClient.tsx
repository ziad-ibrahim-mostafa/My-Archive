'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { startAuthentication } from '@simplewebauthn/browser';
import { useTranslations } from 'next-intl';
import {
  formatAppDate,
  formatAppNumber,
  type AppLocale,
} from '@/lib/i18n/config';
import type { EnrollmentPurpose } from '@/lib/services/devices';
import { AdminSubNav } from '@/components/admin/AdminSubNav';

interface DeviceItem {
  id: string;
  role: 'admin_device' | 'reader_device' | 'recovery_key';
  label: string;
  aaguid: string | null;
  backup_eligible: number;
  backup_state: number;
  attestation_fmt: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
  revoked_reason: string | null;
  active_sessions: number;
}

interface SecurityEventItem {
  id: number;
  type: string;
  authenticator_id: string | null;
  ip: string | null;
  ua_summary: string | null;
  detail: string | null;
  created_at: number;
}

interface Props {
  locale: AppLocale;
  initialIsStepUpFresh: boolean;
  currentAuthenticatorId: string | null;
  initialDevices: DeviceItem[];
  initialRecoveryCodes: { total: number; remaining: number };
  recentRecoveryEvent: {
    id: number;
    ip: string | null;
    created_at: number;
  } | null;
  initialEvents: SecurityEventItem[];
}

export function DevicesClient({
  locale,
  initialIsStepUpFresh,
  currentAuthenticatorId,
  initialDevices,
  initialRecoveryCodes,
  recentRecoveryEvent,
  initialEvents,
}: Props) {
  const t = useTranslations('devices');
  const router = useRouter();

  const [isStepUpFresh, setIsStepUpFresh] = useState(initialIsStepUpFresh);
  const [devices, setDevices] = useState<DeviceItem[]>(initialDevices);
  const [recoveryStats, setRecoveryStats] = useState(initialRecoveryCodes);
  const [events, setEvents] = useState<SecurityEventItem[]>(initialEvents);

  const [newDeviceLabel, setNewDeviceLabel] = useState('');
  const [generatedLink, setGeneratedLink] = useState<{
    url: string;
    purpose: EnrollmentPurpose;
    label: string;
    expiresAt: number;
  } | null>(null);
  const [freshRecoveryCodes, setFreshRecoveryCodes] = useState<string[] | null>(
    null
  );
  const [dismissedBanner, setDismissedBanner] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  async function refreshOverview() {
    const res = await fetch('/api/admin/devices', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      setIsStepUpFresh(Boolean(data.isStepUpFresh));
      setDevices(data.devices as DeviceItem[]);
      setRecoveryStats(
        data.recoveryCodes as { total: number; remaining: number }
      );
      setEvents(data.events as SecurityEventItem[]);
    }
  }

  async function performStepUp(): Promise<boolean> {
    try {
      const optRes = await fetch('/api/auth/step-up/options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const optData = await optRes.json();
      if (!optRes.ok) {
        setStatusMsg(optData.error?.message ?? 'Step-up options failed.');
        return false;
      }

      const authResp = await startAuthentication({
        optionsJSON: optData.options,
      });

      const verRes = await fetch('/api/auth/step-up/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ response: authResp }),
      });
      const verData = await verRes.json();
      if (!verRes.ok) {
        setStatusMsg(verData.error?.message ?? 'Step-up verification failed.');
        return false;
      }

      setIsStepUpFresh(true);
      await refreshOverview();
      return true;
    } catch (err) {
      setStatusMsg(
        err instanceof Error ? `${err.name}: ${err.message}` : String(err)
      );
      return false;
    }
  }

  async function handleGenerateEnrollment(purpose: EnrollmentPurpose) {
    setBusy(true);
    setStatusMsg(null);
    setGeneratedLink(null);
    try {
      const label =
        newDeviceLabel.trim() ||
        (purpose === 'add_reader'
          ? 'Secondary Reader Device'
          : purpose === 'replace_admin'
            ? 'Replacement Primary PC'
            : 'FIDO2 Recovery Key');

      let res = await fetch('/api/admin/devices/enrollment-tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose, label }),
      });
      let data = await res.json();

      if (res.status === 403 && data.error?.code === 'STEP_UP_REQUIRED') {
        const steppedUp = await performStepUp();
        if (!steppedUp) return;
        res = await fetch('/api/admin/devices/enrollment-tokens', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ purpose, label }),
        });
        data = await res.json();
      }

      if (!res.ok) {
        setStatusMsg(
          data.error?.message ?? 'Failed to generate enrollment token.'
        );
        return;
      }

      setGeneratedLink({
        url: data.enrollmentUrl as string,
        purpose: data.purpose as EnrollmentPurpose,
        label: data.label as string,
        expiresAt: data.expiresAt as number,
      });
      setNewDeviceLabel('');
      await refreshOverview();
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke(deviceId: string) {
    setBusy(true);
    setStatusMsg(null);
    try {
      let res = await fetch(`/api/admin/devices/${deviceId}/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      let data = await res.json();

      if (res.status === 403 && data.error?.code === 'STEP_UP_REQUIRED') {
        const steppedUp = await performStepUp();
        if (!steppedUp) return;
        res = await fetch(`/api/admin/devices/${deviceId}/revoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        data = await res.json();
      }

      if (!res.ok) {
        setStatusMsg(data.error?.message ?? 'Failed to revoke device.');
        return;
      }

      await refreshOverview();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleRegenerateCodes() {
    setBusy(true);
    setStatusMsg(null);
    try {
      let res = await fetch('/api/admin/recovery-codes/regenerate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      let data = await res.json();

      if (res.status === 403 && data.error?.code === 'STEP_UP_REQUIRED') {
        const steppedUp = await performStepUp();
        if (!steppedUp) return;
        res = await fetch('/api/admin/recovery-codes/regenerate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        data = await res.json();
      }

      if (!res.ok) {
        setStatusMsg(
          data.error?.message ?? 'Failed to regenerate recovery codes.'
        );
        return;
      }

      setFreshRecoveryCodes(data.recoveryCodes as string[]);
      await refreshOverview();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-10 max-w-4xl">
      <AdminSubNav activeTab="devices" locale={locale} />

      {/* Persistent Security Banner if Emergency Recovery Was Used */}
      {recentRecoveryEvent && !dismissedBanner && (
        <div className="p-4 border border-[var(--accent)] rounded-[4px] bg-[var(--surface)] flex items-center justify-between gap-4 text-sm">
          <span>
            ⚠{' '}
            {t('recoveryAlertBanner', {
              date: formatAppDate(recentRecoveryEvent.created_at, locale),
              ip: recentRecoveryEvent.ip ?? 'unknown',
            })}
          </span>
          <button
            type="button"
            onClick={() => setDismissedBanner(true)}
            className="px-2.5 py-1 text-xs border rounded-[4px] bg-[var(--bg)] cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Header + Step-Up Status */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--border)] pb-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {t('title')}
          </h1>
          <p className="text-sm text-[var(--text-muted)]">{t('subtitle')}</p>
        </div>

        <div className="flex items-center gap-3">
          <span
            className={`px-2.5 py-1 text-xs font-medium rounded-[4px] border ${
              isStepUpFresh
                ? 'border-[var(--success)] text-[var(--success)]'
                : 'border-[var(--border)] text-[var(--text-muted)]'
            }`}
          >
            {isStepUpFresh ? `✓ ${t('stepUpFreshBadge')}` : t('stepUpRequiredBadge')}
          </span>
          {!isStepUpFresh && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void performStepUp()}
              className="px-3 py-1.5 text-xs font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer hover:opacity-90"
            >
              {t('stepUpBtn')}
            </button>
          )}
        </div>
      </div>

      {statusMsg && (
        <div className="p-3 text-sm border border-[var(--danger)] rounded-[4px] bg-[var(--surface)] text-[var(--danger)]">
          {statusMsg}
        </div>
      )}

      {/* Enrollment Link Generator */}
      <section className="p-5 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-4">
        <h2 className="text-sm font-semibold">{t('enrollReaderTitle')}</h2>

        <div className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            value={newDeviceLabel}
            onChange={(e) => setNewDeviceLabel(e.target.value)}
            placeholder={t('deviceNamePlaceholder')}
            className="flex-1 px-3 py-2 text-sm border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
          />

          <button
            type="button"
            disabled={busy}
            onClick={() => handleGenerateEnrollment('add_reader')}
            className="px-3.5 py-2 text-xs font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer hover:opacity-90 disabled:opacity-50"
          >
            {t('enrollReaderBtn')}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => handleGenerateEnrollment('replace_admin')}
            className="px-3.5 py-2 text-xs font-medium rounded-[4px] border border-[var(--border)] bg-[var(--bg)] cursor-pointer hover:bg-[var(--surface)] disabled:opacity-50"
          >
            {t('replaceAdminBtn')}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => handleGenerateEnrollment('add_recovery_key')}
            className="px-3.5 py-2 text-xs font-medium rounded-[4px] border border-[var(--border)] bg-[var(--bg)] cursor-pointer hover:bg-[var(--surface)] disabled:opacity-50"
          >
            {t('addRecoveryKeyBtn')}
          </button>
        </div>

        {generatedLink && (
          <div className="p-4 border border-[var(--accent)] rounded-[4px] bg-[var(--bg)] space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--accent)]">
                {t('generatedLinkHeader', {
                  purpose: generatedLink.purpose,
                  label: generatedLink.label,
                })}
              </span>
              <span className="text-[var(--text-muted)]">
                {t('ttl10Min')}
              </span>
            </div>
            <div
              dir="ltr"
              className="p-2.5 border border-[var(--border)] rounded bg-[var(--surface)] font-mono break-all select-all"
            >
              {generatedLink.url}
            </div>
          </div>
        )}
      </section>

      {/* Enrolled Devices List */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          {t('activeDevicesTitle')} ({formatAppNumber(devices.length, locale)})
        </h2>

        <div className="border border-[var(--border)] rounded-[4px] overflow-x-auto">
          <table className="w-full text-xs text-start border-collapse">
            <thead className="bg-[var(--surface)] border-b border-[var(--border)]">
              <tr>
                <th className="p-3 text-start">{t('colDevice')}</th>
                <th className="p-3 text-start">{t('colRole')}</th>
                <th className="p-3 text-start">{t('colBinding')}</th>
                <th className="p-3 text-start">{t('colAttestation')}</th>
                <th className="p-3 text-start">{t('colSessions')}</th>
                <th className="p-3 text-start">{t('colEnrolled')}</th>
                <th className="p-3 text-start">{t('colStatus')}</th>
                <th className="p-3 text-start">{t('colAction')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {devices.map((d) => {
                const isCurrent = d.id === currentAuthenticatorId;
                const isRevoked = d.revoked_at !== null;
                const isPrimaryAdmin =
                  d.role === 'admin_device' && !isRevoked;

                return (
                  <tr
                    key={d.id}
                    className={isRevoked ? 'opacity-50' : undefined}
                  >
                    <td className="p-3 font-medium">
                      {d.label}{' '}
                      {isCurrent && (
                        <span className="text-[var(--accent)]">
                          {t('currentDeviceTag')}
                        </span>
                      )}
                    </td>
                    <td className="p-3">{t(`role_${d.role}`)}</td>
                    <td className="p-3">
                      <span className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)]">
                        {d.backup_eligible === 0
                          ? t('be0Badge')
                          : t('be1Badge')}
                      </span>
                    </td>
                    <td className="p-3 font-mono">{d.attestation_fmt}</td>
                    <td className="p-3 font-mono">
                      {formatAppNumber(d.active_sessions, locale)}
                    </td>
                    <td className="p-3 font-mono">
                      {formatAppDate(d.created_at, locale)}
                    </td>
                    <td className="p-3">
                      {isRevoked
                        ? `${t('statusRevoked')} (${d.revoked_reason ?? ''})`
                        : t('statusActive')}
                    </td>
                    <td className="p-3">
                      {!isRevoked && !isPrimaryAdmin && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRevoke(d.id)}
                          className="px-2.5 py-1 rounded border border-[var(--danger)] text-[var(--danger)] cursor-pointer hover:bg-[var(--surface)]"
                        >
                          {t('revokeBtn')}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Emergency Recovery Codes */}
      <section className="p-5 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold">{t('recoveryCodesTitle')}</h2>
            <p className="text-xs text-[var(--text-muted)]">
              {t('recoveryCodesRemaining', {
                remaining: formatAppNumber(recoveryStats.remaining, locale),
                total: formatAppNumber(recoveryStats.total, locale),
              })}
            </p>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={handleRegenerateCodes}
            className="px-3.5 py-2 text-xs font-medium rounded-[4px] border border-[var(--border)] bg-[var(--bg)] cursor-pointer hover:bg-[var(--surface)]"
          >
            {t('regenerateCodesBtn')}
          </button>
        </div>

        {freshRecoveryCodes && (
          <div className="p-4 border border-[var(--accent)] rounded-[4px] bg-[var(--bg)] space-y-3">
            <p className="text-xs font-semibold text-[var(--accent)]">
              {t('newCodesNotice')}
            </p>
            <div
              dir="ltr"
              className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-xs"
            >
              {freshRecoveryCodes.map((code, i) => (
                <div key={code}>
                  {i + 1}. <span className="font-semibold select-all">{code}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Security Events Audit Log */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          {t('securityLogTitle')}
        </h2>
        <div className="border border-[var(--border)] rounded-[4px] overflow-x-auto">
          <table className="w-full text-xs text-start border-collapse">
            <thead className="bg-[var(--surface)] border-b border-[var(--border)]">
              <tr>
                <th className="p-2.5 text-start">{t('colTime')}</th>
                <th className="p-2.5 text-start">{t('colEvent')}</th>
                <th className="p-2.5 text-start">{t('colIp')}</th>
                <th className="p-2.5 text-start">{t('colDetails')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)] font-mono">
              {events.map((ev) => (
                <tr key={ev.id}>
                  <td className="p-2.5 whitespace-nowrap">
                    {formatAppDate(ev.created_at, locale)}
                  </td>
                  <td className="p-2.5 font-semibold">{ev.type}</td>
                  <td className="p-2.5">{ev.ip ?? '—'}</td>
                  <td className="p-2.5 text-[var(--text-muted)] truncate max-w-md">
                    {ev.detail ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
