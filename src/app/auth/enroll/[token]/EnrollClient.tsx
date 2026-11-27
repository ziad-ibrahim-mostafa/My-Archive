'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { startRegistration } from '@simplewebauthn/browser';
import { useTranslations } from 'next-intl';
import type { EnrollmentPurpose } from '@/lib/services/devices';

interface Props {
  rawToken: string;
  purpose: EnrollmentPurpose;
  label: string;
}

export function EnrollClient({ rawToken, purpose, label }: Props) {
  const t = useTranslations('auth');
  const router = useRouter();
  const [revokeAllReaders, setRevokeAllReaders] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const purposeText =
    purpose === 'replace_admin'
      ? t('enrollPurposeAdmin')
      : purpose === 'add_reader'
        ? t('enrollPurposeReader')
        : t('enrollPurposeRecoveryKey');

  async function handleEnroll() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const optRes = await fetch('/api/auth/enroll/options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: rawToken }),
      });
      const optData = await optRes.json();
      if (!optRes.ok) {
        setErrorMsg(optData.error?.message ?? 'Failed to start enrollment.');
        return;
      }

      const regResp = await startRegistration({
        optionsJSON: optData.options,
      });

      const verRes = await fetch('/api/auth/enroll/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: rawToken,
          response: regResp,
          revokeAllReaders,
        }),
      });
      const verData = await verRes.json();
      if (!verRes.ok) {
        setErrorMsg(verData.error?.message ?? 'Enrollment failed.');
        return;
      }

      if (verData.role === 'admin_device') {
        router.push('/admin/devices');
      } else {
        router.push('/');
      }
      router.refresh();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? `${err.name}: ${err.message}` : String(err)
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-6 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-5">
      <div className="space-y-1">
        <p className="text-xs font-mono text-[var(--text-muted)]">
          Device: {label}
        </p>
        <p className="text-sm font-medium">{purposeText}</p>
      </div>

      {purpose === 'replace_admin' && (
        <label className="flex items-center gap-2.5 text-sm cursor-pointer">
          <input
            type="checkbox"
            checked={revokeAllReaders}
            onChange={(e) => setRevokeAllReaders(e.target.checked)}
          />
          <span>{t('enrollRevokeReadersLabel')}</span>
        </label>
      )}

      {errorMsg && (
        <div className="p-3 text-sm border border-[var(--danger)] rounded-[4px] bg-[var(--bg)] text-[var(--danger)]">
          {errorMsg}
        </div>
      )}

      <button
        type="button"
        onClick={handleEnroll}
        disabled={busy}
        className="w-full px-4 py-2.5 text-sm font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer hover:opacity-90 disabled:opacity-50"
      >
        {busy ? '...' : t('enrollSubmitBtn')}
      </button>
    </div>
  );
}
