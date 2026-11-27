'use client';

import React from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { formatAppNumber, type AppLocale } from '@/lib/i18n/config';

export type AdminTabKey =
  | 'desk'
  | 'taxonomy'
  | 'media'
  | 'export'
  | 'trash'
  | 'devices';

interface Props {
  activeTab: AdminTabKey;
  locale?: AppLocale;
  trashCount?: number;
  mediaCount?: number;
}

/**
 * Shared 6-Tab Admin Sub-Navigation Bar.
 * Guarantees identical tab order and presence across all 6 admin routes:
 * 1. Desk (/admin)
 * 2. Taxonomy (/admin/taxonomy)
 * 3. Media (/admin/media)
 * 4. Export & Backups (/admin/export)
 * 5. Trash (/admin/trash)
 * 6. Devices & Security (/admin/devices)
 */
export function AdminSubNav({
  activeTab,
  locale = 'ar',
  trashCount,
  mediaCount,
}: Props) {
  const tAdmin = useTranslations('admin');

  const tabs: {
    key: AdminTabKey;
    href: string;
    label: string;
    count?: number;
  }[] = [
    {
      key: 'desk',
      href: '/admin',
      label: tAdmin('tabDesk'),
    },
    {
      key: 'taxonomy',
      href: '/admin/taxonomy',
      label: tAdmin('tabTaxonomy'),
    },
    {
      key: 'media',
      href: '/admin/media',
      label: tAdmin('tabMedia'),
      count: mediaCount,
    },
    {
      key: 'export',
      href: '/admin/export',
      label: tAdmin('tabExport'),
    },
    {
      key: 'trash',
      href: '/admin/trash',
      label: tAdmin('tabTrash'),
      count: trashCount,
    },
    {
      key: 'devices',
      href: '/admin/devices',
      label: tAdmin('tabDevices'),
    },
  ];

  return (
    <nav
      aria-label="Admin sections"
      className="flex flex-wrap items-center gap-6 border-b border-[var(--border)] pb-3 text-sm"
    >
      {tabs.map((tab) => {
        const isActive = tab.key === activeTab;
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={isActive ? 'page' : undefined}
            className={
              isActive
                ? 'font-semibold text-[var(--accent)] border-b-2 border-[var(--accent)] pb-3 -mb-3.5'
                : 'text-[var(--text-muted)] hover:text-[var(--text)] transition-colors'
            }
          >
            {tab.label}
            {typeof tab.count === 'number' &&
              ` (${formatAppNumber(tab.count, locale)})`}
          </Link>
        );
      })}
    </nav>
  );
}
