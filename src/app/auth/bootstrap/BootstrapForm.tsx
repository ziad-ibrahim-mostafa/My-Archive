'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { startRegistration } from '@simplewebauthn/browser';
import { useTranslations } from 'next-intl';

export function BootstrapForm() {
  const t = useTranslations('auth');
  const [bootstrapSecret, setBootstrapSecret] = useState('');
  const [label, setLabel] = useState('Primary Windows PC');
  const [recoveryPassphrase, setRecoveryPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const optRes = await fetch('/api/auth/bootstrap/options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bootstrapSecret, label }),
      });
      const optData = await optRes.json();
      if (!optRes.ok) {
        setErrorMsg(optData.error?.message ?? 'Failed to start bootstrap.');
        return;
      }

      const regResp = await startRegistration({
        optionsJSON: optData.options,
      });

      const verRes = await fetch('/api/auth/bootstrap/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bootstrapSecret,
          recoveryPassphrase,
          response: regResp,
        }),
      });
      const verData = await verRes.json();
      if (!verRes.ok) {
        setErrorMsg(
          verData.error?.message ?? 'Bootstrap verification failed.'
        );
        return;
      }

      setRecoveryCodes(verData.recoveryCodes as string[]);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? `${err.name}: ${err.message}` : String(err)
      );
    } finally {
      setBusy(false);
    }
  }

  if (recoveryCodes) {
    return (
      <div className="space-y-6 p-6 border border-[var(--border)] rounded-[4px] bg-[var(--surface)]">
        <div className="space-y-2">
          <h2 className="text-lg font-semibold text-[var(--accent)]">
            ✓ {t('recoveryCodesWarningTitle')}
          </h2>
          <p className="text-sm text-[var(--text-muted)] leading-relaxed">
            {t('recoveryCodesWarningText')}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-4 border border-[var(--border)] rounded-[4px] bg-[var(--bg)] font-mono text-sm">
          {recoveryCodes.map((code, idx) => (
            <div key={code} className="flex items-center gap-3">
              <span className="text-xs text-[var(--text-muted)] w-5">
                {idx + 1}.
              </span>
              <span className="font-semibold tracking-wider select-all">
                {code}
              </span>
            </div>
          ))}
        </div>

        <div className="pt-2">
          <Link
            href="/admin/devices"
            className="inline-block px-4 py-2 text-sm font-medium rounded-[4px] bg-[var(--accent)] text-white hover:opacity-90 transition-opacity"
          >
            {t('goToAdminBtn')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-5 p-6 border border-[var(--border)] rounded-[4px] bg-[var(--surface)]"
    >
      <div className="space-y-1.5">
        <label
          htmlFor="bootstrap-secret"
          className="block text-xs font-medium text-[var(--text-muted)]"
        >
          {t('bootstrapSecretLabel')}
        </label>
        <input
          id="bootstrap-secret"
          type="password"
          required
          placeholder="BOOTSTRAP_SECRET"
          value={bootstrapSecret}
          onChange={(e) => setBootstrapSecret(e.target.value)}
          className="w-full px-3 py-2 text-sm border border-[var(--border)] rounded-[4px] bg-[var(--bg)] font-mono"
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="device-label"
          className="block text-xs font-medium text-[var(--text-muted)]"
        >
          {t('deviceLabel')}
        </label>
        <input
          id="device-label"
          type="text"
          required
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          className="w-full px-3 py-2 text-sm border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="recovery-passphrase"
          className="block text-xs font-medium text-[var(--text-muted)]"
        >
          {t('recoveryPassphraseLabel')}
        </label>
        <input
          id="recovery-passphrase"
          type="password"
          required
          minLength={10}
          value={recoveryPassphrase}
          onChange={(e) => setRecoveryPassphrase(e.target.value)}
          placeholder="••••••••••••"
          className="w-full px-3 py-2 text-sm border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
        />
        <p className="text-xs text-[var(--text-muted)]">
          {t('recoveryPassphraseHint')}
        </p>
      </div>

      {errorMsg && (
        <div className="p-3 text-sm border border-[var(--danger)] rounded-[4px] bg-[var(--bg)] text-[var(--danger)]">
          {errorMsg}
        </div>
      )}

      <button
        type="submit"
        disabled={busy}
        className="px-4 py-2.5 text-sm font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer hover:opacity-90 disabled:opacity-50"
      >
        {busy ? '...' : t('bootstrapSubmitBtn')}
      </button>
    </form>
  );
}
