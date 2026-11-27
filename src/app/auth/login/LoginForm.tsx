'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { startAuthentication } from '@simplewebauthn/browser';
import { useTranslations } from 'next-intl';

export function LoginForm() {
  const t = useTranslations('auth');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function handleSignIn() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const optRes = await fetch('/api/auth/login/options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const optData = await optRes.json();
      if (!optRes.ok) {
        setErrorMsg(optData.error?.message ?? 'Failed to start sign-in.');
        return;
      }

      const authResp = await startAuthentication({
        optionsJSON: optData.options,
      });

      const verRes = await fetch('/api/auth/login/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ response: authResp }),
      });
      const verData = await verRes.json();
      if (!verRes.ok) {
        setErrorMsg(verData.error?.message ?? 'Sign-in verification failed.');
        return;
      }

      if (verData.role === 'admin') {
        router.push('/admin');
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
    <div className="p-6 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-4">
      <button
        type="button"
        onClick={handleSignIn}
        disabled={busy}
        className="w-full px-4 py-2.5 text-sm font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer hover:opacity-90 disabled:opacity-50"
      >
        {busy ? '...' : t('loginBtn')}
      </button>

      {errorMsg && (
        <div className="p-3 text-sm border border-[var(--danger)] rounded-[4px] bg-[var(--bg)] text-[var(--danger)]">
          {errorMsg}
        </div>
      )}
    </div>
  );
}
