'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { formatAppDate, formatAppNumber, type AppLocale } from '@/lib/i18n/config';
import type {
  ArticleRecord,
  ArticleRevisionRecord,
} from '@/lib/services/articles';

interface Props {
  locale: AppLocale;
  article: ArticleRecord;
  initialRevisions: ArticleRevisionRecord[];
}

export function RevisionsClient({
  locale,
  article,
  initialRevisions,
}: Props) {
  const t = useTranslations('revisions');
  const router = useRouter();

  const [revisions, setRevisions] =
    useState<ArticleRevisionRecord[]>(initialRevisions);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialRevisions[0]?.id ?? null
  );
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const selectedRev = revisions.find((r) => r.id === selectedId) ?? null;

  async function refreshRevisions() {
    const res = await fetch(
      `/api/admin/articles/${article.id}/revisions`,
      { cache: 'no-store' }
    );
    if (res.ok) {
      const data = (await res.json()) as {
        revisions: ArticleRevisionRecord[];
      };
      setRevisions(data.revisions);
      if (!selectedId && data.revisions[0]) {
        setSelectedId(data.revisions[0].id);
      }
    }
  }

  async function handleTakeSnapshot() {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/admin/articles/${article.id}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          revision: ArticleRevisionRecord;
        };
        await refreshRevisions();
        setSelectedId(data.revision.id);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRestore(revisionId: string) {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch(
        `/api/admin/articles/${article.id}/revisions/${revisionId}/restore`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }
      );
      if (res.ok) {
        setStatusMsg(t('restoredNotice'));
        await refreshRevisions();
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  const activeTitle = article.working_copy?.title ?? article.title;
  const activeContent =
    article.working_copy?.content_md ?? article.content_md;

  return (
    <div className="max-w-5xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border)] pb-4">
        <div className="space-y-1">
          <Link
            href={`/admin/articles/${article.id}`}
            className="text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            {t('backToEditor')}
          </Link>
          <h1 className="text-xl font-semibold">
            {t('title')} — {article.title}
          </h1>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={handleTakeSnapshot}
          className="px-3.5 py-2 text-xs font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer hover:opacity-90"
        >
          {t('takeSnapshotBtn')}
        </button>
      </div>

      {statusMsg && (
        <div className="p-3 text-xs border border-[var(--success)] rounded-[4px] bg-[var(--surface)] text-[var(--success)] font-medium">
          ✓ {statusMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Timeline Sidebar (4 cols) */}
        <div className="lg:col-span-4 border border-[var(--border)] rounded-[4px] divide-y divide-[var(--border)] max-h-[600px] overflow-y-auto">
          {revisions.map((rev) => {
            const isSelected = rev.id === selectedId;
            return (
              <button
                key={rev.id}
                type="button"
                onClick={() => setSelectedId(rev.id)}
                className={`w-full p-3.5 text-start space-y-1 cursor-pointer transition-colors ${
                  isSelected
                    ? 'bg-[var(--surface)] border-s-2 border-s-[var(--accent)]'
                    : 'hover:bg-[var(--surface)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold">
                    {t(`reason_${rev.reason}`)}
                  </span>
                  <span className="font-mono text-[var(--text-muted)]">
                    v{formatAppNumber(rev.version, locale)}
                  </span>
                </div>
                <p className="text-xs truncate text-[var(--text-muted)]">
                  {rev.title}
                </p>
                <p className="text-[11px] font-mono text-[var(--text-muted)]">
                  {formatAppDate(rev.created_at, locale)}
                </p>
              </button>
            );
          })}
        </div>

        {/* Side-by-Side Comparison & Restore (8 cols) */}
        <div className="lg:col-span-8 space-y-4">
          {selectedRev && (
            <div className="p-4 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-4">
              <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold">
                    {t(`reason_${selectedRev.reason}`)} (v
                    {formatAppNumber(selectedRev.version, locale)})
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    {formatAppDate(selectedRev.created_at, locale)} ·{' '}
                    {t('hashLabel')}{' '}
                    <span className="font-mono">
                      {selectedRev.content_hash.slice(0, 12)}
                    </span>
                  </p>
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleRestore(selectedRev.id)}
                  className="px-3.5 py-1.5 text-xs font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer hover:opacity-90"
                >
                  {t('restoreBtn')}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div className="space-y-1.5">
                  <p className="font-semibold text-[var(--accent)]">
                    {t('selectedSnapshotLabel', {
                      version: formatAppNumber(selectedRev.version, locale),
                    })}
                  </p>
                  <div className="p-3 border border-[var(--border)] rounded bg-[var(--bg)] space-y-2">
                    <p className="font-semibold" dir="auto">
                      {selectedRev.title}
                    </p>
                    <pre
                      dir="auto"
                      className="whitespace-pre-wrap font-mono text-xs max-h-96 overflow-y-auto"
                    >
                      {selectedRev.content_md}
                    </pre>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <p className="font-semibold text-[var(--text-muted)]">
                    {t('currentEditorLabel', {
                      version: formatAppNumber(article.version, locale),
                    })}
                  </p>
                  <div className="p-3 border border-[var(--border)] rounded bg-[var(--bg)] space-y-2">
                    <p className="font-semibold" dir="auto">
                      {activeTitle}
                    </p>
                    <pre
                      dir="auto"
                      className="whitespace-pre-wrap font-mono text-xs max-h-96 overflow-y-auto"
                    >
                      {activeContent}
                    </pre>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
