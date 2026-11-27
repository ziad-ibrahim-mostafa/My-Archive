'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export interface PrimaryNavItem {
  href: string;
  label: string;
  matchPrefixes?: string[];
  accent?: boolean;
}

interface Props {
  siteName: string;
  items: PrimaryNavItem[];
  mobileOnly?: boolean;
}

export function PrimaryNavLinks({ siteName, items, mobileOnly = false }: Props) {
  const pathname = usePathname() || '/';
  const isHomeActive = pathname === '/';

  function isItemActive(item: PrimaryNavItem): boolean {
    if (pathname === item.href) return true;
    const prefixes = item.matchPrefixes ?? [item.href];
    return prefixes.some(
      (p) => p !== '/' && (pathname === p || pathname.startsWith(`${p}/`))
    );
  }

  if (mobileOnly) {
    return (
      <nav
        aria-label="Mobile Primary"
        className="sm:hidden flex items-center gap-4 overflow-x-auto border-t border-[var(--border)] px-4 py-2 text-xs whitespace-nowrap"
      >
        {items.map((item) => {
          const active = isItemActive(item);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={`py-0.5 transition-colors ${
                active
                  ? 'text-[var(--accent)] font-semibold border-b-2 border-[var(--accent)]'
                  : item.accent
                    ? 'text-[var(--text)] font-medium hover:text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)]'
              }`}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
    );
  }

  return (
    <div className="flex items-center gap-6">
      <Link
        href="/"
        aria-current={isHomeActive ? 'page' : undefined}
        className={`inline-flex items-center gap-2 text-lg font-semibold tracking-tight transition-colors ${
          isHomeActive
            ? 'text-[var(--accent)]'
            : 'text-[var(--text)] hover:text-[var(--accent)]'
        }`}
      >
        <svg
          aria-hidden="true"
          width="22"
          height="22"
          viewBox="0 0 64 64"
          fill="none"
          className="shrink-0"
        >
          <rect width="64" height="64" rx="14" fill="#9C3D1C" />
          <path
            d="M16 17C16 14.7909 17.7909 13 20 13H44C46.2091 13 48 14.7909 48 17V47C48 49.2091 46.2091 51 44 51H20C17.7909 51 16 49.2091 16 47V17Z"
            fill="#FBFAF7"
          />
          <path d="M36 13H43V27L39.5 24.5L36 27V13Z" fill="#9C3D1C" />
          <rect x="22" y="24" width="11" height="2.8" rx="1.4" fill="#1F1E1C" />
          <rect x="22" y="31" width="20" height="2.6" rx="1.3" fill="#6B6760" />
          <rect x="22" y="37" width="17" height="2.6" rx="1.3" fill="#6B6760" />
          <rect x="22" y="43" width="13" height="2.6" rx="1.3" fill="#9C3D1C" />
        </svg>
        <span>{siteName}</span>
      </Link>

      <nav
        aria-label="Primary"
        className="hidden sm:flex items-center gap-5 text-[15px]"
      >
        {items.map((item) => {
          const active = isItemActive(item);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={`py-1 transition-colors ${
                active
                  ? 'text-[var(--accent)] font-semibold border-b-2 border-[var(--accent)]'
                  : item.accent
                    ? 'text-[var(--text)] font-medium hover:text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)]'
              }`}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
