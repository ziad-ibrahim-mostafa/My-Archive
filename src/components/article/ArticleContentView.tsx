'use client';

import React, { useRef } from 'react';

interface Props {
  html: string;
  lang: 'ar' | 'en';
  dir: 'auto' | 'rtl' | 'ltr';
  copiedLabel?: string;
  copyLabel?: string;
}

export function ArticleContentView({
  html,
  lang,
  dir,
  copiedLabel = '✓ Copied',
  copyLabel = 'Copy',
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  async function handleContainerClick(e: React.MouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const btn = target.closest<HTMLButtonElement>(
      'button.code-copy-btn[data-copy-code="1"]'
    );
    if (!btn) return;

    const wrapper = btn.closest('.code-block-wrapper');
    const pre = wrapper?.querySelector('pre');
    const codeText = pre?.textContent ?? '';

    try {
      await navigator.clipboard.writeText(codeText);
      btn.textContent = copiedLabel;
      setTimeout(() => {
        btn.textContent = copyLabel;
      }, 1800);
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <div
      ref={containerRef}
      lang={lang}
      dir={dir}
      onClick={handleContainerClick}
      className="prose-editorial w-full"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
