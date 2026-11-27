'use client';

import React from 'react';

interface Props {
  label?: string;
  wordLabel?: string;
  pdfLabel?: string;
  mdLabel?: string;
  slug?: string;
  unlistedToken?: string;
  showMarkdown?: boolean;
}

/**
 * Article Export & Print-to-PDF Controls:
 * - Word (.docx): Direct server-generated OpenXML `.docx` download with full Arabic RTL `<w:bidi/>` support.
 * - PDF (.pdf): Invokes the browser's native Print-to-PDF engine (`window.print()`) with `src/styles/print.css`
 *   so Arabic Noto Naskh Arabic ligatures, RTL paragraphs, and LTR Shiki code blocks render with 100% fidelity.
 * - Markdown (.md): Direct portable Markdown + YAML frontmatter download for authenticated devices.
 */
export function PrintArticleButton({
  label,
  wordLabel = 'Word (.docx)',
  pdfLabel = 'PDF (.pdf)',
  mdLabel = 'Markdown (.md)',
  slug,
  unlistedToken,
  showMarkdown = false,
}: Props) {
  const queryKey = unlistedToken
    ? `token=${encodeURIComponent(unlistedToken)}`
    : slug
      ? `slug=${encodeURIComponent(slug)}`
      : '';

  if (!queryKey) return null;

  const docxHref = `/api/articles/download?${queryKey}&format=docx`;
  const mdHref = `/api/articles/download?${queryKey}&format=md`;

  return (
    <div className="no-print inline-flex flex-wrap items-center gap-1.5">
      <a
        href={docxHref}
        download
        className="px-2.5 py-1.5 text-xs font-medium rounded-[4px] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors inline-flex items-center gap-1"
      >
        <span>⬇</span>
        <span>{wordLabel}</span>
      </a>

      <button
        type="button"
        onClick={() => window.print()}
        className="px-2.5 py-1.5 text-xs font-medium rounded-[4px] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors inline-flex items-center gap-1 cursor-pointer"
      >
        <span>⬇</span>
        <span>{pdfLabel}</span>
      </button>

      {showMarkdown && (
        <a
          href={mdHref}
          download
          className="px-2.5 py-1.5 text-xs font-medium rounded-[4px] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors inline-flex items-center gap-1"
        >
          <span>⬇</span>
          <span>{mdLabel}</span>
        </a>
      )}

      {void label}
    </div>
  );
}
