'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  formatAppDate,
  formatAppNumber,
  type AppLocale,
} from '@/lib/i18n/config';
import { formatBytesLabel } from '@/components/article/ArticleAttachmentsList';
import { AdminSubNav } from '@/components/admin/AdminSubNav';
import type {
  AdminMediaAssetItem,
  MediaReconciliationSummary,
} from '@/lib/services/media';

interface Props {
  locale: AppLocale;
  initialItems: AdminMediaAssetItem[];
  initialSummary: MediaReconciliationSummary;
}

export function MediaClient({
  locale,
  initialItems,
  initialSummary,
}: Props) {
  const t = useTranslations('media');
  const router = useRouter();

  const [items, setItems] = useState<AdminMediaAssetItem[]>(initialItems);
  const [summary, setSummary] =
    useState<MediaReconciliationSummary>(initialSummary);
  const [activeTab, setActiveTab] = useState<
    'all' | 'image' | 'file' | 'orphaned' | 'public' | 'shared_warning'
  >('all');

  // Upload state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadAlt, setUploadAlt] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Edit Alt state
  const [editingAltId, setEditingAltId] = useState<string | null>(null);
  const [editAltVal, setEditAltVal] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function refreshLibrary() {
    const res = await fetch('/api/admin/media', { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as {
        items: AdminMediaAssetItem[];
        summary: MediaReconciliationSummary;
      };
      setItems(data.items);
      setSummary(data.summary);
    }
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedFile) return;

    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const form = new FormData();
      form.append('file', selectedFile);
      if (uploadAlt.trim()) {
        form.append('altText', uploadAlt.trim());
      }

      const res = await fetch('/api/admin/media', {
        method: 'POST',
        body: form,
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Upload failed.');
        return;
      }

      setSelectedFile(null);
      setUploadAlt('');
      setStatusMsg(t('msgUploaded'));
      await refreshLibrary();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveAlt(id: string) {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/admin/media/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ altText: editAltVal }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Failed to update alt text.');
        return;
      }

      setEditingAltId(null);
      setStatusMsg(t('msgAltUpdated'));
      await refreshLibrary();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/admin/media/${id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Failed to delete asset.');
        return;
      }

      setStatusMsg(t('msgDeleted'));
      await refreshLibrary();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyMarkdown(item: AdminMediaAssetItem) {
    try {
      await navigator.clipboard.writeText(item.canonical_markdown);
      setCopiedId(item.id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === item.id ? null : prev));
      }, 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  const filteredItems = items.filter((item) => {
    if (activeTab === 'image') return item.kind === 'image';
    if (activeTab === 'file') return item.kind === 'file';
    if (activeTab === 'orphaned') return item.is_orphan;
    if (activeTab === 'public') return item.used_in_public;
    if (activeTab === 'shared_warning')
      return item.shared_public_private_warning;
    return true;
  });

  const isReconciled =
    summary.missingDiskFilesCount === 0 &&
    summary.untrackedDiskFilesCount === 0;

  return (
    <div className="space-y-8 w-full">
      <AdminSubNav
        activeTab="media"
        locale={locale}
        mediaCount={summary.totalAssets}
      />

      {/* Header + Storage Reconciliation Badge */}
      <header className="border-b border-[var(--border)] pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {t('title')}
          </h1>
          <p className="text-sm text-[var(--text-muted)] leading-relaxed">
            {t('subtitle')}
          </p>
        </div>

        <span
          className={`px-2.5 py-1 text-xs rounded-[4px] border shrink-0 ${
            isReconciled
              ? 'border-[var(--success)] text-[var(--success)]'
              : 'border-[var(--danger)] text-[var(--danger)]'
          }`}
        >
          {isReconciled
            ? t('reconciliationOk', {
                count: formatAppNumber(summary.totalAssets, locale),
              })
            : t('reconciliationWarning', {
                missing: formatAppNumber(
                  summary.missingDiskFilesCount,
                  locale
                ),
                untracked: formatAppNumber(
                  summary.untrackedDiskFilesCount,
                  locale
                ),
              })}
        </span>
      </header>

      {statusMsg && (
        <div
          role="status"
          className="p-3 text-xs border border-[var(--success)] rounded-[4px] bg-[var(--surface)] text-[var(--success)] font-medium"
        >
          ✓ {statusMsg}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="p-3 text-xs border border-[var(--danger)] rounded-[4px] bg-[var(--surface)] text-[var(--danger)] font-medium"
        >
          {errorMsg}
        </div>
      )}

      {/* Upload Form */}
      <form
        onSubmit={handleUpload}
        className="p-5 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-4 text-xs"
      >
        <h2 className="text-sm font-semibold">{t('uploadSectionTitle')}</h2>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div className="sm:col-span-5 space-y-1">
            <label className="block text-[var(--text-muted)] font-medium">
              {t('chooseFileLabel')}
            </label>
            <input
              type="file"
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                setSelectedFile(f);
              }}
              className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
            />
          </div>

          <div className="sm:col-span-5 space-y-1">
            <label className="block text-[var(--text-muted)] font-medium">
              {t('altTextLabel')}
            </label>
            <input
              type="text"
              dir="auto"
              value={uploadAlt}
              onChange={(e) => setUploadAlt(e.target.value)}
              placeholder={t('altTextPlaceholder')}
              className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
            />
          </div>

          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={busy || !selectedFile}
              className="w-full px-3.5 py-2 rounded-[4px] bg-[var(--accent)] text-white font-medium cursor-pointer hover:opacity-90 disabled:opacity-50"
            >
              {busy ? t('uploadingBtn') : t('uploadBtn')}
            </button>
          </div>
        </div>
      </form>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {(
          [
            {
              key: 'all',
              label: t('filterAll', {
                count: formatAppNumber(summary.totalAssets, locale),
              }),
            },
            {
              key: 'image',
              label: t('filterImages', {
                count: formatAppNumber(summary.imagesCount, locale),
              }),
            },
            {
              key: 'file',
              label: t('filterFiles', {
                count: formatAppNumber(summary.filesCount, locale),
              }),
            },
            {
              key: 'orphaned',
              label: t('filterOrphaned', {
                count: formatAppNumber(summary.orphanedCount, locale),
              }),
            },
            {
              key: 'public',
              label: t('filterPublic'),
            },
            {
              key: 'shared_warning',
              label: t('filterSharedWarning', {
                count: formatAppNumber(summary.sharedWarningCount, locale),
              }),
            },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            className={`px-3 py-1.5 rounded-[4px] border cursor-pointer transition-colors ${
              activeTab === tab.key
                ? 'border-[var(--accent)] bg-[var(--accent)] text-white font-medium'
                : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Assets List */}
      {filteredItems.length === 0 ? (
        <div className="p-8 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] text-center text-sm text-[var(--text-muted)]">
          {t('emptyLibrary')}
        </div>
      ) : (
        <div className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-[4px]">
          {filteredItems.map((item) => {
            const isEditingAlt = editingAltId === item.id;
            const previewUrl =
              item.kind === 'image'
                ? `/media/${item.id}${
                    item.variants.includes(640) ? '?w=640' : ''
                  }`
                : `/media/${item.id}?download=1`;

            return (
              <div key={item.id} className="p-4 space-y-3 text-xs">
                {item.shared_public_private_warning && (
                  <div className="p-2.5 border border-[var(--danger)] rounded-[4px] bg-[var(--surface)] text-[var(--danger)] font-medium">
                    {t('sharedPublicPrivateAlert')}
                  </div>
                )}

                <div className="flex flex-col sm:flex-row gap-4 items-start justify-between">
                  <div className="flex gap-4 items-start min-w-0 flex-1">
                    {item.kind === 'image' ? (
                      <a
                        href={`/media/${item.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-20 h-20 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] overflow-hidden shrink-0 flex items-center justify-center"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={previewUrl}
                          alt={item.alt_text || item.original_filename}
                          className="w-full h-full object-cover"
                        />
                      </a>
                    ) : (
                      <a
                        href={previewUrl}
                        className="w-20 h-20 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] shrink-0 flex flex-col items-center justify-center gap-1 font-mono text-[var(--text-muted)] hover:border-[var(--accent)]"
                      >
                        <span className="text-lg">📄</span>
                        <span>
                          {item.storage_key.split('.').pop()?.toUpperCase()}
                        </span>
                      </a>
                    )}

                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          dir="auto"
                          className="text-sm font-semibold truncate"
                        >
                          {item.original_filename}
                        </span>

                        {item.is_orphan && (
                          <span className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]">
                            {t('orphanBadge')}
                          </span>
                        )}

                        {item.used_in_public && (
                          <span className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] text-[var(--accent)] font-medium">
                            🌐 {t('publicBadge')}
                          </span>
                        )}

                        {!item.is_orphan && !item.used_in_public && (
                          <span className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)]">
                            🔒 {t('privateBadge')}
                          </span>
                        )}

                        {item.has_trashed_references && (
                          <span className="px-2 py-0.5 rounded border border-[var(--danger)] text-[var(--danger)]">
                            {t('trashedRefBadge')}
                          </span>
                        )}
                      </div>

                      <div
                        dir="ltr"
                        className="flex flex-wrap items-center gap-2.5 font-mono text-[var(--text-muted)]"
                      >
                        <span>{item.canonical_path}</span>
                        <span>·</span>
                        <span>{formatBytesLabel(item.size_bytes, locale)}</span>
                        {item.width && item.height && (
                          <>
                            <span>·</span>
                            <span>
                              {item.width}×{item.height}px
                            </span>
                          </>
                        )}
                        {item.variants.length > 0 && (
                          <>
                            <span>·</span>
                            <span>
                              {item.variants.map((w) => `${w}w`).join(', ')}
                            </span>
                          </>
                        )}
                        <span>·</span>
                        <span>{formatAppDate(item.created_at, locale)}</span>
                      </div>

                      {/* Linked Articles List */}
                      {item.linked_articles.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <span className="text-[var(--text-muted)]">
                            {t('linkedArticlesLabel')}
                          </span>
                          {item.linked_articles.map((art, i) => (
                            <Link
                              key={`${art.id}-${art.usage}-${i}`}
                              href={
                                art.deleted_at
                                  ? '/admin/trash'
                                  : `/admin/articles/${art.id}`
                              }
                              dir="auto"
                              className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]"
                            >
                              {art.title} ({art.usage}
                              {art.deleted_at ? ' · trash' : ''})
                            </Link>
                          ))}
                        </div>
                      )}

                      {/* Alt Text Display / Inline Edit */}
                      {item.kind === 'image' && (
                        <div className="pt-1">
                          {isEditingAlt ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="text"
                                dir="auto"
                                value={editAltVal}
                                onChange={(e) => setEditAltVal(e.target.value)}
                                className="flex-1 min-w-[200px] px-2.5 py-1 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
                              />
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleSaveAlt(item.id)}
                                className="px-3 py-1 rounded-[4px] bg-[var(--accent)] text-white cursor-pointer"
                              >
                                {t('saveAltBtn')}
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingAltId(null)}
                                className="px-2.5 py-1 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] cursor-pointer"
                              >
                                ✕
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2 text-[var(--text-muted)]">
                              <span>{t('altTextLabel')}</span>
                              <span dir="auto" className="text-[var(--text)]">
                                {item.alt_text || '—'}
                              </span>
                              <button
                                type="button"
                                aria-label={t('saveAltBtn')}
                                onClick={() => {
                                  setEditingAltId(item.id);
                                  setEditAltVal(item.alt_text);
                                }}
                                className="min-w-6 min-h-6 px-1.5 py-0.5 rounded border border-transparent hover:border-[var(--border)] text-[var(--accent)] hover:bg-[var(--surface)] cursor-pointer inline-flex items-center justify-center"
                              >
                                ✎
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleCopyMarkdown(item)}
                      className="px-2.5 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      {copiedId === item.id
                        ? t('copiedMarkdownBtn')
                        : t('copyMarkdownBtn')}
                    </button>

                    <button
                      type="button"
                      disabled={busy || !item.is_orphan}
                      title={
                        !item.is_orphan ? t('deleteBlockedHint') : undefined
                      }
                      onClick={() => handleDelete(item.id)}
                      className="px-2.5 py-1.5 rounded-[4px] border border-[var(--border)] text-[var(--danger)] cursor-pointer hover:bg-[var(--surface)] disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {t('deleteBtn')}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
