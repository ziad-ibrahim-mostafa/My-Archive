import React from 'react';
import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/lib/i18n/config';
import { getViewerContext } from '@/lib/auth/session';
import { ThemeAndLocaleControls } from './ThemeAndLocaleControls';
import { PrimaryNavLinks, type PrimaryNavItem } from './PrimaryNavLinks';

interface SiteHeaderProps {
  locale: AppLocale;
  siteName: string;
}

export async function SiteHeader({ locale, siteName }: SiteHeaderProps) {
  const t = await getTranslations('nav');
  const ctx = await getViewerContext();

  const roleLabel =
    ctx.role === 'admin'
      ? t('roleAdmin')
      : ctx.role === 'reader'
        ? t('roleReader')
        : ctx.role === 'recovery'
          ? t('roleRecovery')
          : undefined;

  const navItems: PrimaryNavItem[] = [
    {
      href: '/articles',
      label: t('archive'),
      matchPrefixes: ['/articles', '/u'],
    },
    {
      href: '/categories',
      label: t('categories'),
      matchPrefixes: ['/categories', '/tags'],
    },
    {
      href: '/search',
      label: `⌕ ${t('search')}`,
      matchPrefixes: ['/search'],
    },
  ];

  if (ctx.role === 'admin' || ctx.role === 'reader') {
    navItems.push({
      href: '/favorites',
      label: t('favorites'),
      matchPrefixes: ['/favorites'],
    });
  }

  if (ctx.role === 'admin') {
    navItems.push(
      {
        href: '/admin',
        label: t('adminDesk'),
        matchPrefixes: [
          '/admin/articles',
          '/admin/taxonomy',
          '/admin/media',
          '/admin/export',
          '/admin/trash',
        ],
      },
      {
        href: '/admin/devices',
        label: t('devices'),
        matchPrefixes: ['/admin/devices'],
      }
    );
  }

  if (ctx.role === 'recovery') {
    navItems.push({
      href: '/auth/recover',
      label: t('roleRecovery'),
      matchPrefixes: ['/auth/recover'],
      accent: true,
    });
  }

  if (ctx.role === 'anonymous') {
    navItems.push({
      href: '/auth/login',
      label: t('signIn'),
      matchPrefixes: ['/auth/login', '/auth/bootstrap'],
      accent: true,
    });
  }

  return (
    <header className="site-header no-print sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--bg)]/95 backdrop-blur-sm">
      <div className="app-layout-container mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
        <PrimaryNavLinks siteName={siteName} items={navItems} />

        <div className="flex items-center gap-2">
          <ThemeAndLocaleControls
            currentLocale={locale}
            viewerRole={ctx.role}
            roleLabel={roleLabel}
            signOutLabel={t('signOut')}
            switchLanguageLabel={t('switchLanguage')}
            toggleThemeLabel={t('toggleTheme')}
            lightLabel={t('themeLight')}
            darkLabel={t('themeDark')}
          />
        </div>
      </div>
      <PrimaryNavLinks siteName={siteName} items={navItems} mobileOnly />
    </header>
  );
}
