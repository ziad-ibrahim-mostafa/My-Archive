'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { CategoryRecord } from '@/lib/services/articles';
import type { AppLocale } from '@/lib/i18n/config';
import { MarkdownCodeMirror } from '@/components/editor/MarkdownCodeMirror';

interface Props {
  locale: AppLocale;
  categories: CategoryRecord[];
}

export function NewArticleClient({ locale, categories }: Props) {
  const t = useTranslations('editor');
  const router = useRouter();

  const [title, setTitle] = useState('');
  const [slugPreview, setSlugPreview] = useState('');
  const [customSlug, setCustomSlug] = useState('');
  const [categoryId, setCategoryId] = useState<string>('');
  const [visibility, setVisibility] = useState<
    'private' | 'unlisted' | 'public'
  >('private');
  const [excerpt, setExcerpt] = useState('');
  const [contentMd, setContentMd] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [showSettingsDrawer, setShowSettingsDrawer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!title.trim()) {
      setSlugPreview('');
      return;
    }
    const timer = setTimeout(async () => {
      const params = new URLSearchParams({
        title: title.trim(),
        categoryId,
      });
      const res = await fetch(`/api/admin/slug-preview?${params.toString()}`);
      if (res.ok) {
        const data = (await res.json()) as { slug: string };
        setSlugPreview(data.slug);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [title, categoryId]);

  async function handleCreate(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const tags = tagsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await fetch('/api/admin/articles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          slug: customSlug.trim() || undefined,
          categoryId: categoryId || null,
          visibility,
          excerpt,
          contentMd,
          tags,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Failed to create article.');
        return;
      }

      router.push(`/admin/articles/${data.article.id as string}`);
      router.refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="w-full space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border)] pb-4">
        <div className="flex items-center gap-4">
          <Link
            href="/admin"
            className="text-sm text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            {t('backToArticles')}
          </Link>
          <h1 className="text-lg font-semibold">{t('newArticleHeading')}</h1>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setShowSettingsDrawer((prev) => !prev)}
            className={`px-3 py-1.5 rounded-[4px] border cursor-pointer transition-colors ${
              showSettingsDrawer
                ? 'border-[var(--accent)] bg-[var(--accent)] text-white font-medium'
                : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--bg)]'
            }`}
          >
            ⚙ {t('settingsTitle')}
          </button>

          <button
            type="button"
            disabled={busy || !title.trim()}
            onClick={() => void handleCreate()}
            className="px-4 py-1.5 text-xs font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer hover:opacity-90 disabled:opacity-50"
          >
            {busy ? '...' : t('saveDraftBtn')}
          </button>
        </div>
      </div>

      <form onSubmit={handleCreate} className="space-y-5">
        <div className="space-y-2">
          <input
            type="text"
            required
            dir="auto"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('titlePlaceholder')}
            className="w-full px-4 py-3 text-2xl font-semibold border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
          />

          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)]">
            <span>{t('slugLabel')}</span>
            <input
              type="text"
              dir="ltr"
              value={customSlug}
              onChange={(e) => setCustomSlug(e.target.value)}
              placeholder={slugPreview || 'auto-ascii-slug'}
              className="px-2.5 py-1 font-mono text-xs border border-[var(--border)] rounded-[4px] bg-[var(--surface)] w-64"
            />
            <span>({t('slugUnlockedNotice')})</span>
          </div>
        </div>

        {showSettingsDrawer && (
          <div className="space-y-4 p-4 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1">
                <label className="block font-medium text-[var(--text-muted)]">
                  {t('visibilityLabel')}
                </label>
                <select
                  value={visibility}
                  onChange={(e) =>
                    setVisibility(
                      e.target.value as 'private' | 'unlisted' | 'public'
                    )
                  }
                  className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
                >
                  <option value="private">{t('visibilityPrivate')}</option>
                  <option value="unlisted">{t('visibilityUnlisted')}</option>
                  <option value="public">{t('visibilityPublic')}</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="block font-medium text-[var(--text-muted)]">
                  {t('categoryLabel')}
                </label>
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
                >
                  <option value="">{t('noCategory')}</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {locale === 'ar' ? c.name_ar : c.name_en}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="block font-medium text-[var(--text-muted)]">
                  {t('tagsLabel')}
                </label>
                <input
                  type="text"
                  dir="auto"
                  value={tagsText}
                  onChange={(e) => setTagsText(e.target.value)}
                  placeholder="sqlite, architecture, مذكرات"
                  className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[var(--text-muted)]">
                {t('excerptLabel')}
              </label>
              <textarea
                rows={2}
                dir="auto"
                value={excerpt}
                onChange={(e) => setExcerpt(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
              />
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="p-3 text-sm border border-[var(--danger)] rounded-[4px] bg-[var(--surface)] text-[var(--danger)]">
            {errorMsg}
          </div>
        )}

        <div className="space-y-1.5">
          <MarkdownCodeMirror
            value={contentMd}
            onChange={setContentMd}
            onSaveShortcut={() => void handleCreate()}
          />
        </div>
      </form>
    </div>
  );
}
