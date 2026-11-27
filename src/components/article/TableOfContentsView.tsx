'use client';

import React, { useEffect, useState } from 'react';
import type { TocItem } from '@/lib/markdown/render';

interface Props {
  toc: TocItem[];
  titleLabel: string;
  minHeadings?: number;
  collapsible?: boolean;
}

export function TableOfContentsView({
  toc,
  titleLabel,
  minHeadings = 3,
  collapsible = false,
}: Props) {
  const [activeId, setActiveId] = useState<string>(toc[0]?.id ?? '');

  useEffect(() => {
    if (toc.length < minHeadings) return;

    const OFFSET_PX = 128; // Just below the pinned 64px site header

    function updateActiveHeading() {
      const scrollY = window.scrollY;
      const nearBottom =
        window.innerHeight + scrollY >=
        document.documentElement.scrollHeight - 40;

      if (nearBottom && toc.length > 0) {
        setActiveId(toc[toc.length - 1]!.id);
        return;
      }

      let currentId = toc[0]?.id ?? '';
      for (const item of toc) {
        const el = document.getElementById(item.id);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top <= OFFSET_PX) {
          currentId = item.id;
        } else {
          break;
        }
      }
      setActiveId(currentId);
    }

    updateActiveHeading();
    window.addEventListener('scroll', updateActiveHeading, { passive: true });
    window.addEventListener('resize', updateActiveHeading, { passive: true });
    return () => {
      window.removeEventListener('scroll', updateActiveHeading);
      window.removeEventListener('resize', updateActiveHeading);
    };
  }, [toc, minHeadings]);

  if (toc.length < minHeadings) {
    return null;
  }

  const tocList = (
    <ul className="space-y-1.5 text-[15px] leading-relaxed">
      {toc.map((item) => {
        const isActive = activeId === item.id;
        return (
          <li
            key={item.id}
            dir={item.dir}
            className={item.level === 3 ? 'ps-4 text-sm' : ''}
          >
            <a
              href={`#${item.id}`}
              onClick={() => setActiveId(item.id)}
              aria-current={isActive ? 'location' : undefined}
              className={`block py-1.5 px-3 rounded-[4px] border-s-3 transition-all leading-snug ${
                isActive
                  ? 'border-[var(--accent)] bg-[var(--bg)] text-[var(--accent)] font-semibold shadow-2xs'
                  : 'border-transparent text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--bg)]/60 font-medium'
              }`}
            >
              {item.text}
            </a>
          </li>
        );
      })}
    </ul>
  );

  if (collapsible) {
    return (
      <nav
        aria-label={titleLabel}
        className="w-full border border-[var(--border)] rounded-[6px] bg-[var(--surface)] shadow-xs"
      >
        <details className="group">
          <summary className="px-4 py-3 text-sm font-semibold tracking-tight text-[var(--text)] cursor-pointer flex items-center justify-between select-none">
            <span>
              {titleLabel} ({toc.length})
            </span>
            <span
              aria-hidden="true"
              className="text-xs text-[var(--text-muted)] transition-transform group-open:rotate-180"
            >
              ▾
            </span>
          </summary>
          <div className="px-4 pb-4 pt-2 border-t border-[var(--border)]">
            {tocList}
          </div>
        </details>
      </nav>
    );
  }

  return (
    <nav
      aria-label={titleLabel}
      className="w-full p-6 border border-[var(--border)] rounded-[6px] bg-[var(--surface)] space-y-4 shadow-xs"
    >
      <p className="text-base font-semibold tracking-tight text-[var(--text)] border-b border-[var(--border)] pb-3">
        {titleLabel}
      </p>
      {tocList}
    </nav>
  );
}
