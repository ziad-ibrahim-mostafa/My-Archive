'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { startAuthentication } from '@simplewebauthn/browser';
import { useTranslations } from 'next-intl';

interface Props {
  isRecoverySessionActive: boolean;
}

export function RecoverClient({ isRecoverySessionActive }: Props) {
  const t = useTranslations('auth');
  const router = useRouter();
  const [code, setCode] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [newDeviceLabel, setNewDeviceLabel] = useState(
    'Replacement Primary Windows PC'
  );
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function handleCodeRecovery(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/auth/recover/code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, passphrase }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Recovery failed.');
        return;
      }
      router.refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleKeyRecovery() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const optRes = await fetch('/api/auth/recover/key/options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const optData = await optRes.json();
      if (!optRes.ok) {
        setErrorMsg(optData.error?.message ?? 'Failed to start key recovery.');
        return;
      }

      const authResp = await startAuthentication({
        optionsJSON: optData.options,
      });

      const verRes = await fetch('/api/auth/recover/key/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ response: authResp }),
      });
      const verData = await verRes.json();
      if (!verRes.ok) {
        setErrorMsg(verData.error?.message ?? 'Recovery key verification failed.');
        return;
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

  async function handleStartReplacement() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/admin/devices/enrollment-tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purpose: 'replace_admin',
          label: newDeviceLabel,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(
          data.error?.message ?? 'Failed to create replacement token.'
        );
        return;
      }

      router.push(`/auth/enroll/${data.token as string}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (isRecoverySessionActive) {
    return (
      <div className="p-6 border border-[var(--accent)] rounded-[4px] bg-[var(--surface)] space-y-5">
        <div className="space-y-1.5">
          <h2 className="text-lg font-semibold text-[var(--accent)]">
            {t('recoverySessionActiveTitle')}
          </h2>
          <p className="text-sm text-[var(--text-muted)] leading-relaxed">
            {t('recoverySessionActiveText')}
          </p>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="replacement-label"
            className="block text-xs font-medium text-[var(--text-muted)]"
          >
            {t('deviceLabel')}
          </label>
          <input
            id="replacement-label"
            type="text"
            value={newDeviceLabel}
            onChange={(e) => setNewDeviceLabel(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
          />
        </div>

        {errorMsg && (
          <div className="p-3 text-sm border border-[var(--danger)] rounded-[4px] bg-[var(--bg)] text-[var(--danger)]">
            {errorMsg}
          </div>
        )}

        <button
          type="button"
          onClick={handleStartReplacement}
          disabled={busy}
          className="w-full px-4 py-2.5 text-sm font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer hover:opacity-90 disabled:opacity-50"
        >
          {busy ? '...' : t('recoveryReplaceNowBtn')}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleCodeRecovery}
        className="p-6 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-4"
      >
        <div className="space-y-1.5">
          <label
            htmlFor="recovery-code"
            className="block text-xs font-medium text-[var(--text-muted)]"
          >
            {t('recoverCodeLabel')}
          </label>
          <input
            id="recovery-code"
            type="text"
            required
            placeholder="XXXX-XXXX-XXXX"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-[var(--border)] rounded-[4px] bg-[var(--bg)] font-mono uppercase"
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="recovery-pass"
            className="block text-xs font-medium text-[var(--text-muted)]"
          >
            {t('recoverPassphraseLabel')}
          </label>
          <input
            id="recovery-pass"
            type="password"
            required
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
          />
        </div>

        {errorMsg && (
          <div className="p-3 text-sm border border-[var(--danger)] rounded-[4px] bg-[var(--bg)] text-[var(--danger)]">
            {errorMsg}
          </div>
        )}

        <button
          type="submit"
          disabled={busy}
          className="w-full px-4 py-2.5 text-sm font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer hover:opacity-90 disabled:opacity-50"
        >
          {busy ? '...' : t('recoverWithCodeBtn')}
        </button>
      </form>

      <div className="p-4 border border-[var(--border)] rounded-[4px] bg-[var(--surface)]">
        <button
          type="button"
          onClick={handleKeyRecovery}
          disabled={busy}
          className="w-full px-4 py-2 text-sm font-medium rounded-[4px] border border-[var(--border)] bg-[var(--bg)] cursor-pointer hover:bg-[var(--surface)] disabled:opacity-50"
        >
          {t('recoverWithKeyBtn')}
        </button>
      </div>
    </div>
  );
}
