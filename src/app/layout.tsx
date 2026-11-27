import React from 'react';
import type { Metadata } from 'next';
import '@fontsource-variable/noto-naskh-arabic';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/400-italic.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/600.css';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import { getActiveLocale } from '@/lib/i18n/request';
import { getLocaleDirection } from '@/lib/i18n/config';
import { runMigrations, verifyDatabaseSetup } from '@/lib/db';
import { SiteHeader } from '@/components/layout/SiteHeader';
import { SiteFooter } from '@/components/layout/SiteFooter';
import '@/styles/globals.css';

export const metadata: Metadata = {
  title: 'My Archive',
  description: 'Personal Knowledge & Writing Platform',
};

const themeInitScript = `
(function() {
  try {
    var stored = localStorage.getItem('theme');
    var theme = (stored === 'dark' || stored === 'light')
      ? stored
      : (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', theme);
  } catch (e) {}
})();
`;

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  runMigrations();
  const report = verifyDatabaseSetup();
  const locale = await getActiveLocale();
  const dir = getLocaleDirection(locale);
  const messages = await getMessages();
  const siteName = locale === 'ar' ? report.siteNameAr : report.siteNameEn;

  return (
    <html lang={locale} dir={dir} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="flex flex-col min-h-screen">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:start-3 focus:z-50 focus:px-4 focus:py-2 focus:rounded-[4px] focus:bg-[var(--accent)] focus:text-white focus:text-xs focus:font-semibold"
        >
          {locale === 'ar'
            ? 'تخطي إلى المحتوى الرئيسي'
            : 'Skip to main content'}
        </a>
        <NextIntlClientProvider locale={locale} messages={messages}>
          <SiteHeader locale={locale} siteName={siteName} />
          <main
            id="main-content"
            className="app-layout-container flex-1 w-full mx-auto px-4 sm:px-6 lg:px-8 py-10"
          >
            {children}
          </main>
          <SiteFooter siteName={siteName} />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
