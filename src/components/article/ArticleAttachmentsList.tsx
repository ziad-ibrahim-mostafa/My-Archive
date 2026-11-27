import React from 'react';
import { formatAppNumber, type AppLocale } from '@/lib/i18n/config';

export interface AttachmentViewItem {
  id: string;
  storage_key: string;
  kind: 'image' | 'file';
  mime_type: string;
  original_filename: string;
  size_bytes: number;
}

interface Props {
  attachments: AttachmentViewItem[];
  locale: AppLocale;
  titleLabel: string;
  downloadLabel: string;
  unlistedToken?: string | null;
}

export function formatBytesLabel(bytes: number, locale: AppLocale): string {
  if (bytes < 1024) {
    return `${formatAppNumber(bytes, locale)} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${formatAppNumber(Math.max(1, Math.round(kb)), locale)} KB`;
  }
  const mb = (kb / 1024).toFixed(1);
  return `${mb} MB`;
}

export function ArticleAttachmentsList({
  attachments,
  locale,
  titleLabel,
  downloadLabel,
  unlistedToken,
}: Props) {
  if (!attachments || attachments.length === 0) {
    return null;
  }

  return (
    <section
      aria-labelledby="article-attachments-heading"
      className="pt-6 border-t border-[var(--border)] space-y-3"
    >
      <h2
        id="article-attachments-heading"
        className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]"
      >
        {titleLabel}
      </h2>

      <ul className="divide-y divide-[var(--border)] border-t border-b border-[var(--border)] text-sm">
        {attachments.map((att) => {
          const href = unlistedToken
            ? `/u/${encodeURIComponent(unlistedToken)}/media/${encodeURIComponent(att.id)}?download=1`
            : `/media/${encodeURIComponent(att.id)}?download=1`;
          const ext =
            att.storage_key.split('.').pop()?.toUpperCase() ??
            att.kind.toUpperCase();

          return (
            <li
              key={att.id}
              className="py-2.5 flex items-center justify-between gap-4"
            >
              <a
                href={href}
                className="flex items-center gap-2 font-medium hover:text-[var(--accent)] transition-colors min-w-0"
              >
                <span aria-hidden="true">📄</span>
                <span dir="auto" className="truncate">
                  {att.original_filename}
                </span>
              </a>

              <div className="flex items-center gap-3 text-xs font-mono text-[var(--text-muted)] shrink-0">
                <span>
                  {formatBytesLabel(att.size_bytes, locale)} · {ext}
                </span>
                <a
                  href={href}
                  aria-label={`${downloadLabel} ${att.original_filename}`}
                  className="no-print px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)] font-sans"
                >
                  ↓ {downloadLabel}
                </a>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
