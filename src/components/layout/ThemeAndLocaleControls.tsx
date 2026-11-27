'use client';

import React, { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { AppLocale } from '@/lib/i18n/config';
import type { ViewerRole } from '@/lib/auth/session';

interface Props {
  currentLocale: AppLocale;
  viewerRole: ViewerRole;
  roleLabel?: string;
  signOutLabel: string;
  switchLanguageLabel: string;
  toggleThemeLabel: string;
  lightLabel: string;
  darkLabel: string;
}

export function ThemeAndLocaleControls({
  currentLocale,
  viewerRole,
  roleLabel,
  signOutLabel,
  switchLanguageLabel,
  toggleThemeLabel,
  lightLabel,
  darkLabel,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [isSwitchingLocale, setIsSwitchingLocale] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const prevLocaleRef = React.useRef<AppLocale>(currentLocale);

  useEffect(() => {
    const current = document.documentElement.getAttribute('data-theme');
    if (current === 'dark' || current === 'light') {
      setTheme(current);
    } else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
      setTheme('dark');
    }
  }, []);

  // Complete fade-in once the server-rendered locale prop updates after router.refresh()
  useEffect(() => {
    if (prevLocaleRef.current !== currentLocale) {
      prevLocaleRef.current = currentLocale;
      const root = document.documentElement;
      root.setAttribute('data-locale-switching', 'in');
      const timer = window.setTimeout(() => {
        if (root.getAttribute('data-locale-switching') === 'in') {
          root.removeAttribute('data-locale-switching');
        }
        setIsSwitchingLocale(false);
      }, 220);
      return () => window.clearTimeout(timer);
    }
  }, [currentLocale]);

  function handleToggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('theme', next);
    } catch {
      // ignore storage errors
    }
  }

  async function handleSwitchLocale(targetLocale: AppLocale) {
    if (targetLocale === currentLocale || isSwitchingLocale || isPending) {
      return;
    }

    setIsSwitchingLocale(true);
    const root = document.documentElement;
    const prefersReducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;

    if (!prefersReducedMotion) {
      root.setAttribute('data-locale-switching', 'out');
    }

    try {
      const fadeDelay = prefersReducedMotion
        ? Promise.resolve()
        : new Promise<void>((resolve) => window.setTimeout(resolve, 100));

      const [res] = await Promise.all([
        fetch('/api/locale', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ locale: targetLocale }),
        }),
        fadeDelay,
      ]);

      if (!res.ok) {
        throw new Error('Failed to switch locale');
      }

      startTransition(() => {
        router.refresh();
      });
    } catch {
      root.removeAttribute('data-locale-switching');
      setIsSwitchingLocale(false);
    }
  }

  async function handleSignOut() {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    startTransition(() => {
      router.push('/');
      router.refresh();
    });
  }

  const busy = isPending || isSwitchingLocale;

  return (
    <div className="flex items-center gap-1.5 sm:gap-2">
      {viewerRole !== 'anonymous' && roleLabel && (
        <span className="px-2 py-0.5 text-xs font-medium rounded-[4px] bg-[var(--surface)] text-[var(--accent)]">
          {roleLabel}
        </span>
      )}

      {viewerRole !== 'anonymous' && (
        <button
          type="button"
          onClick={handleSignOut}
          disabled={busy}
          className="h-8 px-2.5 text-xs rounded-[4px] transition-colors cursor-pointer hover:bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50"
        >
          {signOutLabel}
        </button>
      )}

      <div
        role="group"
        aria-label={switchLanguageLabel}
        aria-busy={isSwitchingLocale}
        dir="ltr"
        className="inline-flex items-center gap-0.5 text-[13px]"
      >
        <button
          type="button"
          lang="ar"
          aria-pressed={currentLocale === 'ar'}
          disabled={busy || currentLocale === 'ar'}
          onClick={() => void handleSwitchLocale('ar')}
          className={`h-8 px-2 rounded-[4px] transition-colors ${
            currentLocale === 'ar'
              ? 'text-[var(--accent)] font-semibold cursor-default'
              : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] cursor-pointer'
          } disabled:opacity-80`}
        >
          عربي
        </button>
        <span aria-hidden="true" className="text-[var(--border)] select-none text-xs">
          /
        </span>
        <button
          type="button"
          lang="en"
          aria-pressed={currentLocale === 'en'}
          disabled={busy || currentLocale === 'en'}
          onClick={() => void handleSwitchLocale('en')}
          className={`h-8 px-2 rounded-[4px] font-mono text-xs transition-colors ${
            currentLocale === 'en'
              ? 'text-[var(--accent)] font-semibold cursor-default'
              : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] cursor-pointer'
          } disabled:opacity-80`}
        >
          EN
        </button>
      </div>

      <span aria-hidden="true" className="h-3.5 w-px bg-[var(--border)] mx-0.5" />

      <button
        type="button"
        onClick={handleToggleTheme}
        aria-label={toggleThemeLabel}
        title={toggleThemeLabel}
        className="h-8 px-2.5 text-[13px] rounded-[4px] transition-colors cursor-pointer text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] flex items-center gap-1.5"
      >
        <span aria-hidden="true" className="text-sm leading-none">
          {theme === 'dark' ? '☾' : '☀'}
        </span>
        <span className="hidden sm:inline">{theme === 'dark' ? darkLabel : lightLabel}</span>
      </button>
    </div>
  );
}
