'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { startAuthentication } from '@simplewebauthn/browser';
import { useTranslations } from 'next-intl';
import {
  formatAppDate,
  formatAppNumber,
  type AppLocale,
} from '@/lib/i18n/config';
import type { ArticleRecord, CategoryRecord } from '@/lib/services/articles';
import type { TocItem } from '@/lib/markdown/render';
import {
  MarkdownCodeMirror,
  type UploadedMediaInfo,
} from '@/components/editor/MarkdownCodeMirror';
import { ArticleContentView } from '@/components/article/ArticleContentView';
import { formatBytesLabel } from '@/components/article/ArticleAttachmentsList';
import { TableOfContentsView } from '@/components/article/TableOfContentsView';

interface Props {
  locale: AppLocale;
  initialArticle: ArticleRecord;
  initialCategories: CategoryRecord[];
}

export function ArticleEditorClient({
  locale,
  initialArticle,
  initialCategories,
}: Props) {
  const t = useTranslations('editor');
  const router = useRouter();

  const [article, setArticle] = useState<ArticleRecord>(initialArticle);
  const [categories, setCategories] =
    useState<CategoryRecord[]>(initialCategories);

  // Content state (hydrated from working_copy if one exists, otherwise live article)
  const [title, setTitle] = useState(
    initialArticle.working_copy
      ? initialArticle.working_copy.title
      : initialArticle.title
  );
  const [excerpt, setExcerpt] = useState(
    initialArticle.working_copy
      ? initialArticle.working_copy.excerpt
      : initialArticle.excerpt
  );
  const [contentMd, setContentMd] = useState(
    initialArticle.working_copy
      ? initialArticle.working_copy.content_md
      : initialArticle.content_md
  );

  // View modes & live preview state (defaults to full-page 'write' mode like Word)
  const [viewMode, setViewMode] = useState<'write' | 'split' | 'preview'>(
    'write'
  );
  const [focusMode, setFocusMode] = useState(false);
  const [showSettingsDrawer, setShowSettingsDrawer] = useState(
    () =>
      initialArticle.version === 1 && !initialArticle.content_md.trim()
  );
  const [previewHtml, setPreviewHtml] = useState<string>('');
  const [previewToc, setPreviewToc] = useState<TocItem[]>([]);
  const [liveWordCount, setLiveWordCount] = useState<number>(
    initialArticle.word_count
  );
  const [liveReadingTimeMin, setLiveReadingTimeMin] = useState<number>(
    initialArticle.reading_time_min
  );
  const [autosaveState, setAutosaveState] = useState<
    'idle' | 'saving' | 'saved' | 'offline'
  >('idle');

  // Metadata state
  const [slugInput, setSlugInput] = useState(initialArticle.slug);
  const [confirmSlugChange, setConfirmSlugChange] = useState(false);
  const [visibility, setVisibility] = useState<
    'private' | 'unlisted' | 'public'
  >(initialArticle.visibility);
  const [isFeatured, setIsFeatured] = useState(
    initialArticle.is_featured === 1
  );
  const [categoryId, setCategoryId] = useState<string>(
    initialArticle.category_id ?? ''
  );
  const [tagsText, setTagsText] = useState(
    initialArticle.tags.map((tg) => tg.name).join(', ')
  );
  const [attachments, setAttachments] = useState<ArticleRecord['attachments']>(
    initialArticle.attachments ?? []
  );
  const drawerAttachInputRef = useRef<HTMLInputElement | null>(null);
  const [lang, setLang] = useState<'ar' | 'en'>(initialArticle.lang);
  const [dir, setDir] = useState<'auto' | 'rtl' | 'ltr'>(initialArticle.dir);
  const [publishedDateStr, setPublishedDateStr] = useState(
    initialArticle.published_at
      ? new Date(initialArticle.published_at).toISOString().slice(0, 10)
      : ''
  );

  // Inline New Category inputs
  const [showNewCat, setShowNewCat] = useState(false);
  const [newCatAr, setNewCatAr] = useState('');
  const [newCatEn, setNewCatEn] = useState('');

  // Status & Conflict state
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflictState, setConflictState] = useState<{
    expectedVersion: number;
    currentVersion: number;
    liveArticle: {
      version: number;
      title: string;
      excerpt: string;
      contentMd: string;
    };
  } | null>(null);

  const isFirstMount = useRef(true);
  const isPublished = article.status === 'published';
  const isSlugLocked = article.first_published_at !== null;
  const slugChanged = slugInput.trim().toLowerCase() !== article.slug;
  const crashBufferKey = `archive_crash_buffer:${article.id}`;

  // 1. Live Server-Side Markdown Preview & Metrics
  useEffect(() => {
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/admin/markdown/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title,
            excerpt,
            contentMd,
            unlistedToken: article.unlisted_token,
            copyLabel: t('copyCode'),
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            html: string;
            toc: TocItem[];
            wordCount: number;
            readingTimeMin: number;
          };
          setPreviewHtml(data.html);
          setPreviewToc(data.toc);
          setLiveWordCount(data.wordCount);
          setLiveReadingTimeMin(data.readingTimeMin);
        }
      } catch {
        // ignore offline preview errors
      }
    }, 220);

    return () => clearTimeout(timer);
  }, [title, excerpt, contentMd, article.unlisted_token, t]);

  // 2. 3-Second Idle Autosave + Local Crash Buffer Fallback
  useEffect(() => {
    if (isFirstMount.current) {
      isFirstMount.current = false;
      return;
    }

    // Mirror to local crash buffer immediately
    try {
      localStorage.setItem(
        crashBufferKey,
        JSON.stringify({
          title,
          excerpt,
          contentMd,
          savedAt: Date.now(),
        })
      );
    } catch {
      // ignore storage errors
    }

    const timer = setTimeout(async () => {
      if (!title.trim()) return;
      setAutosaveState('saving');
      try {
        if (article.status === 'published') {
          const wcRes = await fetch(
            `/api/admin/articles/${article.id}/working-copy`,
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                title,
                excerpt,
                contentMd,
                baseVersion:
                  article.working_copy?.base_version ?? article.version,
              }),
            }
          );
          if (wcRes.ok) {
            const wcData = (await wcRes.json()) as { article: ArticleRecord };
            setArticle(wcData.article);
            setAutosaveState('saved');
            localStorage.removeItem(crashBufferKey);
          } else {
            setAutosaveState('offline');
          }
        } else {
          const draftRes = await fetch(`/api/admin/articles/${article.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              expectedVersion: article.version,
              title,
              excerpt,
              contentMd,
            }),
          });
          if (draftRes.ok) {
            const draftData = (await draftRes.json()) as {
              article: ArticleRecord;
            };
            setArticle(draftData.article);
            if (!isSlugLocked && draftData.article.slug_is_custom === 0) {
              setSlugInput(draftData.article.slug);
            }
            setAutosaveState('saved');
            localStorage.removeItem(crashBufferKey);
          } else {
            setAutosaveState('offline');
          }
        }
      } catch {
        setAutosaveState('offline');
      }
    }, 3000);

    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, excerpt, contentMd]);

  function cycleViewMode() {
    setViewMode((prev) =>
      prev === 'write' ? 'split' : prev === 'split' ? 'preview' : 'write'
    );
  }

  function syncFromArticleRecord(updated: ArticleRecord) {
    setArticle(updated);
    setTitle(updated.working_copy ? updated.working_copy.title : updated.title);
    setExcerpt(
      updated.working_copy ? updated.working_copy.excerpt : updated.excerpt
    );
    setContentMd(
      updated.working_copy
        ? updated.working_copy.content_md
        : updated.content_md
    );
    setSlugInput(updated.slug);
    setConfirmSlugChange(false);
    setVisibility(updated.visibility);
    setIsFeatured(updated.is_featured === 1);
    setCategoryId(updated.category_id ?? '');
    setTagsText(updated.tags.map((tg) => tg.name).join(', '));
    setAttachments(updated.attachments ?? []);
    setLang(updated.lang);
    setDir(updated.dir);
    setPublishedDateStr(
      updated.published_at
        ? new Date(updated.published_at).toISOString().slice(0, 10)
        : ''
    );
  }

  async function performStepUp(): Promise<boolean> {
    try {
      const optRes = await fetch('/api/auth/step-up/options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const optData = await optRes.json();
      if (!optRes.ok) {
        setErrorMsg(optData.error?.message ?? 'Step-up options failed.');
        return false;
      }
      const authResp = await startAuthentication({
        optionsJSON: optData.options,
      });
      const verRes = await fetch('/api/auth/step-up/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ response: authResp }),
      });
      const verData = await verRes.json();
      if (!verRes.ok) {
        setErrorMsg(verData.error?.message ?? 'Step-up verification failed.');
        return false;
      }
      return true;
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? `${err.name}: ${err.message}` : String(err)
      );
      return false;
    }
  }

  async function handleSaveDraftOrMetadata() {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setConflictState(null);
    try {
      const tags = tagsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const publishedAt = publishedDateStr
        ? Date.parse(`${publishedDateStr}T12:00:00Z`)
        : null;

      if (isPublished) {
        const wcRes = await fetch(
          `/api/admin/articles/${article.id}/working-copy`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              title,
              excerpt,
              contentMd,
              baseVersion:
                article.working_copy?.base_version ?? article.version,
            }),
          }
        );
        const wcData = await wcRes.json();
        if (!wcRes.ok) {
          setErrorMsg(
            wcData.error?.message ?? 'Failed to save working copy.'
          );
          return;
        }
      }

      const patchPayload: Record<string, unknown> = {
        expectedVersion: article.version,
        slug: slugChanged ? slugInput.trim().toLowerCase() : undefined,
        confirmSlugChange: slugChanged ? confirmSlugChange : undefined,
        visibility,
        isFeatured: visibility === 'public' ? isFeatured : false,
        categoryId: categoryId || null,
        tags,
        attachmentMediaIds: attachments.map((a) => a.id),
        lang,
        dir,
        publishedAt,
      };

      if (!isPublished) {
        patchPayload.title = title;
        patchPayload.excerpt = excerpt;
        patchPayload.contentMd = contentMd;
      }

      let res = await fetch(`/api/admin/articles/${article.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patchPayload),
      });
      let data = await res.json();

      if (res.status === 403 && data.error?.code === 'STEP_UP_REQUIRED') {
        const ok = await performStepUp();
        if (!ok) return;
        res = await fetch(`/api/admin/articles/${article.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patchPayload),
        });
        data = await res.json();
      }

      if (res.status === 409 && data.error?.code === 'VERSION_CONFLICT') {
        setConflictState(data.error);
        return;
      }

      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Failed to save article.');
        return;
      }

      syncFromArticleRecord(data.article as ArticleRecord);
      setAutosaveState('saved');
      const savedVersion = formatAppNumber(
        (data.article as ArticleRecord).version,
        locale
      );
      setStatusMsg(
        isPublished
          ? t('msgSavedWorkingCopy', { version: savedVersion })
          : t('msgSavedDraft', { version: savedVersion })
      );
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handlePublish(forceOverwriteConflict = false) {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      if (isPublished) {
        const wcRes = await fetch(
          `/api/admin/articles/${article.id}/working-copy`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              title,
              excerpt,
              contentMd,
              baseVersion:
                article.working_copy?.base_version ?? article.version,
            }),
          }
        );
        if (!wcRes.ok) {
          const wcErr = await wcRes.json();
          setErrorMsg(wcErr.error?.message ?? 'Failed to save working copy.');
          return;
        }
      } else {
        const tags = tagsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const publishedAt = publishedDateStr
          ? Date.parse(`${publishedDateStr}T12:00:00Z`)
          : null;

        const saveRes = await fetch(`/api/admin/articles/${article.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            expectedVersion: article.version,
            title,
            excerpt,
            contentMd,
            slug: slugChanged ? slugInput.trim().toLowerCase() : undefined,
            confirmSlugChange: slugChanged ? confirmSlugChange : undefined,
            visibility,
            isFeatured: visibility === 'public' ? isFeatured : false,
            categoryId: categoryId || null,
            tags,
            attachmentMediaIds: attachments.map((a) => a.id),
            lang,
            dir,
            publishedAt,
          }),
        });
        const saveData = await saveRes.json();
        if (!saveRes.ok) {
          setErrorMsg(saveData.error?.message ?? 'Failed to save before publish.');
          return;
        }
        setArticle(saveData.article as ArticleRecord);
      }

      let res = await fetch(`/api/admin/articles/${article.id}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          forceOverwriteConflict,
        }),
      });
      let data = await res.json();

      if (res.status === 403 && data.error?.code === 'STEP_UP_REQUIRED') {
        const ok = await performStepUp();
        if (!ok) return;
        res = await fetch(`/api/admin/articles/${article.id}/publish`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            forceOverwriteConflict,
          }),
        });
        data = await res.json();
      }

      if (res.status === 409 && data.error?.code === 'VERSION_CONFLICT') {
        setConflictState(data.error);
        return;
      }

      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Publish failed.');
        return;
      }

      setConflictState(null);
      syncFromArticleRecord(data.article as ArticleRecord);
      setAutosaveState('saved');
      setStatusMsg(
        t('msgPublished', {
          version: formatAppNumber(
            (data.article as ArticleRecord).version,
            locale
          ),
        })
      );
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleDiscardWorkingCopy() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/admin/articles/${article.id}/working-copy`,
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }
      );
      const data = await res.json();
      if (res.ok) {
        syncFromArticleRecord(data.article as ArticleRecord);
        setStatusMsg(t('msgDiscardedWorkingCopy'));
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleUnpublish() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/admin/articles/${article.id}/unpublish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (res.ok) {
        syncFromArticleRecord(data.article as ArticleRecord);
        setStatusMsg(t('msgUnpublished'));
        router.refresh();
      } else {
        setErrorMsg(data.error?.message ?? 'Failed to unpublish.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRotateToken() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/admin/articles/${article.id}/token/rotate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }
      );
      const data = await res.json();
      if (res.ok) {
        setArticle((prev) => ({
          ...prev,
          unlisted_token: data.unlistedToken as string,
          version: data.version as number,
        }));
        setStatusMsg(t('msgRotatedToken'));
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleManualSnapshot() {
    setBusy(true);
    setErrorMsg(null);
    try {
      await handleSaveDraftOrMetadata();
      const res = await fetch(`/api/admin/articles/${article.id}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        setStatusMsg(t('msgSavedSnapshot'));
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateCategory() {
    if (!newCatAr.trim() || !newCatEn.trim()) return;
    setBusy(true);
    try {
      const res = await fetch('/api/admin/categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nameAr: newCatAr,
          nameEn: newCatEn,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        const created = data.category as CategoryRecord;
        setCategories((prev) => [...prev, created]);
        setCategoryId(created.id);
        setNewCatAr('');
        setNewCatEn('');
        setShowNewCat(false);
      } else {
        setErrorMsg(data.error?.message ?? 'Failed to create category.');
      }
    } finally {
      setBusy(false);
    }
  }

  const autosaveLabel =
    autosaveState === 'saving'
      ? t('autosaveSaving')
      : autosaveState === 'saved'
        ? `✓ ${t('autosaveSaved')}`
        : autosaveState === 'offline'
          ? `⚠ ${t('autosaveOffline')}`
          : t('autosaveIdle');

  return (
    <div className="w-full space-y-6">
      {/* Top Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border)] pb-4">
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/admin"
            className="text-sm text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            {t('backToArticles')}
          </Link>
          <span className="text-xs text-[var(--text-muted)]">
            {t('statsSummary', {
              version: formatAppNumber(article.version, locale),
              words: formatAppNumber(liveWordCount, locale),
              minutes: formatAppNumber(liveReadingTimeMin, locale),
            })}{' '}
            · {autosaveLabel}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {/* Segmented View Mode Switcher (Write / Split / Preview) */}
          <div className="flex items-center border border-[var(--border)] rounded-[4px] overflow-hidden bg-[var(--surface)]">
            {(['write', 'split', 'preview'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setViewMode(m)}
                className={`px-2.5 py-1 cursor-pointer transition-colors ${
                  viewMode === m
                    ? 'bg-[var(--accent)] text-white font-medium'
                    : 'hover:bg-[var(--bg)]'
                }`}
              >
                {m === 'write'
                  ? t('modeWrite')
                  : m === 'split'
                    ? t('modeSplit')
                    : t('modePreview')}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowSettingsDrawer((prev) => !prev)}
            className={`px-2.5 py-1.5 rounded-[4px] border cursor-pointer transition-colors ${
              showSettingsDrawer
                ? 'border-[var(--accent)] bg-[var(--accent)] text-white font-medium'
                : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--bg)]'
            }`}
          >
            ⚙ {t('settingsTitle')}
          </button>

          <button
            type="button"
            onClick={() => setFocusMode((prev) => !prev)}
            className="px-2.5 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] cursor-pointer hover:bg-[var(--bg)]"
          >
            {focusMode ? t('exitFocusModeBtn') : t('focusModeBtn')}
          </button>

          <Link
            href={`/admin/articles/${article.id}/preview`}
            className="px-2.5 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--bg)]"
          >
            {t('fullPreviewLink')}
          </Link>

          <Link
            href={`/admin/articles/${article.id}/revisions`}
            className="px-2.5 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--bg)]"
          >
            {t('revisionsLink')}
          </Link>

          <button
            type="button"
            disabled={busy}
            onClick={handleManualSnapshot}
            className="px-2.5 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] cursor-pointer hover:bg-[var(--bg)]"
          >
            {t('manualSnapshotBtn')}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={handleSaveDraftOrMetadata}
            className="px-3 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] font-medium cursor-pointer hover:border-[var(--accent)]"
          >
            {isPublished ? t('saveWorkingCopyBtn') : t('saveDraftBtn')}
          </button>

          {isPublished && article.working_copy && (
            <button
              type="button"
              disabled={busy}
              onClick={handleDiscardWorkingCopy}
              className="px-2.5 py-1.5 rounded-[4px] border border-[var(--danger)] text-[var(--danger)] cursor-pointer"
            >
              {t('discardWorkingCopyBtn')}
            </button>
          )}

          {isPublished && (
            <button
              type="button"
              disabled={busy}
              onClick={handleUnpublish}
              className="px-2.5 py-1.5 rounded-[4px] border border-[var(--border)] text-[var(--text-muted)] cursor-pointer hover:text-[var(--text)]"
            >
              {t('unpublishBtn')}
            </button>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => handlePublish(false)}
            className="px-3.5 py-1.5 rounded-[4px] bg-[var(--accent)] text-white font-medium cursor-pointer hover:opacity-90 disabled:opacity-50"
          >
            {isPublished ? t('publishChangesBtn') : t('publishBtn')}
          </button>
        </div>
      </div>

      {/* Working Copy Notice Banner for Published Articles */}
      {isPublished && !focusMode && (
        <div className="p-3.5 border border-[var(--accent)] rounded-[4px] bg-[var(--surface)] text-xs leading-relaxed">
          ⓘ {t('workingCopyBanner')}
        </div>
      )}

      {/* 409 Version Conflict Resolution Modal */}
      {conflictState && (
        <div className="p-5 border-2 border-[var(--danger)] rounded-[4px] bg-[var(--surface)] space-y-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-[var(--danger)]">
              {t('conflictTitle')} (
              {formatAppNumber(conflictState.expectedVersion, locale)} →{' '}
              {formatAppNumber(conflictState.currentVersion, locale)})
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              {t('conflictText')}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div className="p-3 border border-[var(--border)] rounded bg-[var(--bg)] space-y-1">
              <p className="font-semibold">{t('conflictYourCopy')}</p>
              <p dir="auto" className="font-medium">
                {title}
              </p>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap">
                {contentMd}
              </pre>
            </div>
            <div className="p-3 border border-[var(--border)] rounded bg-[var(--bg)] space-y-1">
              <p className="font-semibold">
                {t('conflictLiveCopy', {
                  version: formatAppNumber(
                    conflictState.liveArticle.version,
                    locale
                  ),
                })}
              </p>
              <p dir="auto" className="font-medium">
                {conflictState.liveArticle.title}
              </p>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap">
                {conflictState.liveArticle.contentMd}
              </pre>
            </div>
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => handlePublish(true)}
              className="px-3.5 py-2 text-xs font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer"
            >
              {t('conflictOverwriteBtn')}
            </button>
          </div>
        </div>
      )}

      {statusMsg && (
        <div className="p-3 text-xs border border-[var(--success)] rounded-[4px] bg-[var(--surface)] text-[var(--success)] font-medium">
          ✓ {statusMsg}
        </div>
      )}

      {errorMsg && (
        <div className="p-3 text-xs border border-[var(--danger)] rounded-[4px] bg-[var(--surface)] text-[var(--danger)] font-medium">
          {errorMsg}
        </div>
      )}

      {/* Title & Permanent ASCII Slug Bar */}
      <div className="space-y-2">
        <input
          type="text"
          dir="auto"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t('titlePlaceholder')}
          className="w-full px-3.5 py-2.5 text-xl font-semibold border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
        />

        {!focusMode && (
          <>
            <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)]">
              <span>{t('slugLabel')}</span>
              <input
                type="text"
                dir="ltr"
                value={slugInput}
                onChange={(e) => setSlugInput(e.target.value)}
                className="px-2.5 py-1 font-mono text-xs border border-[var(--border)] rounded-[4px] bg-[var(--surface)] w-64"
              />
              <span>
                {isSlugLocked
                  ? t('slugLockedNotice')
                  : t('slugUnlockedNotice')}
              </span>

              {isSlugLocked && slugChanged && (
                <label className="flex items-center gap-1.5 text-[var(--accent)] font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmSlugChange}
                    onChange={(e) => setConfirmSlugChange(e.target.checked)}
                  />
                  <span>{t('confirmSlugChangeLabel')}</span>
                </label>
              )}

              {/* Quick Metadata Summary Pills (click to toggle Settings drawer) */}
              <div className="ms-auto flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowSettingsDrawer((prev) => !prev)}
                  className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] text-[var(--text)] font-sans cursor-pointer"
                >
                  {visibility === 'public'
                    ? `🌐 ${t('visibilityPublic')}`
                    : visibility === 'unlisted'
                      ? `🔗 ${t('visibilityUnlisted')}`
                      : `🔒 ${t('visibilityPrivate')}`}
                </button>
                <button
                  type="button"
                  onClick={() => setShowSettingsDrawer((prev) => !prev)}
                  className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] text-[var(--text)] font-sans cursor-pointer"
                >
                  {categoryId
                    ? (() => {
                        const c = categories.find((cat) => cat.id === categoryId);
                        return c
                          ? locale === 'ar'
                            ? c.name_ar
                            : c.name_en
                          : t('noCategory');
                      })()
                    : t('noCategory')}
                </button>
                <button
                  type="button"
                  onClick={() => setShowSettingsDrawer((prev) => !prev)}
                  className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] text-[var(--text)] font-sans cursor-pointer"
                >
                  {lang === 'ar' ? t('langOptionAr') : t('langOptionEn')} ·{' '}
                  {dir.toUpperCase()}
                </button>
              </div>
            </div>

            {article.slug_history.length > 0 && (
              <p className="text-xs text-[var(--text-muted)]">
                {t('redirectHistoryLabel')}{' '}
                <span dir="ltr" className="font-mono">
                  {article.slug_history.map((s) => `/${s}`).join(', ')}
                </span>
              </p>
            )}
          </>
        )}
      </div>

      {/* Unlisted Secret Link Box */}
      {!focusMode &&
        article.visibility === 'unlisted' &&
        article.unlisted_token && (
          <div className="p-4 border border-[var(--accent)] rounded-[4px] bg-[var(--surface)] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="space-y-1">
              <p className="font-semibold text-[var(--accent)]">
                🔗 {t('unlistedLinkTitle')}
              </p>
              <code className="block p-1.5 border border-[var(--border)] rounded bg-[var(--bg)] select-all">
                /u/{article.unlisted_token}
              </code>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={handleRotateToken}
              className="px-3 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] cursor-pointer hover:border-[var(--accent)] shrink-0"
            >
              {t('rotateTokenBtn')}
            </button>
          </div>
        )}

      {/* Metadata & Taxonomy Drawer / Grid (toggled via ⚙ Settings button, hidden in Focus Mode) */}
      {!focusMode && showSettingsDrawer && (
        <>
          <section className="p-4 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-4 text-xs">
            <h2 className="font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {t('settingsTitle')}
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1">
                <label className="block font-medium text-[var(--text-muted)]">
                  {t('visibilityLabel')}
                </label>
                <select
                  value={visibility}
                  onChange={(e) => {
                    const nextVis = e.target.value as
                      | 'private'
                      | 'unlisted'
                      | 'public';
                    setVisibility(nextVis);
                    if (nextVis !== 'public') setIsFeatured(false);
                  }}
                  className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
                >
                  <option value="private">{t('visibilityPrivate')}</option>
                  <option value="unlisted">{t('visibilityUnlisted')}</option>
                  <option value="public">{t('visibilityPublic')}</option>
                </select>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="block font-medium text-[var(--text-muted)]">
                    {t('categoryLabel')}
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowNewCat(!showNewCat)}
                    className="text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    {t('newCategoryBtn')}
                  </button>
                </div>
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
                  className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
                />
              </div>

              <div className="space-y-1">
                <label className="block font-medium text-[var(--text-muted)]">
                  {t('langLabel')}
                </label>
                <select
                  value={lang}
                  onChange={(e) => setLang(e.target.value as 'ar' | 'en')}
                  className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
                >
                  <option value="ar">{t('langOptionAr')}</option>
                  <option value="en">{t('langOptionEn')}</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="block font-medium text-[var(--text-muted)]">
                  {t('dirLabel')}
                </label>
                <select
                  value={dir}
                  onChange={(e) =>
                    setDir(e.target.value as 'auto' | 'rtl' | 'ltr')
                  }
                  className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
                >
                  <option value="auto">{t('dirOptionAuto')}</option>
                  <option value="rtl">{t('dirOptionRtl')}</option>
                  <option value="ltr">{t('dirOptionLtr')}</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="block font-medium text-[var(--text-muted)]">
                  {t('publishedAtLabel')}
                </label>
                <input
                  type="date"
                  value={publishedDateStr}
                  onChange={(e) => setPublishedDateStr(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)] font-mono"
                />
              </div>
            </div>

            {showNewCat && (
              <div className="p-3 border border-[var(--border)] rounded bg-[var(--bg)] flex flex-wrap items-center gap-3">
                <input
                  type="text"
                  dir="rtl"
                  placeholder={t('newCategoryArPlaceholder')}
                  value={newCatAr}
                  onChange={(e) => setNewCatAr(e.target.value)}
                  className="px-2.5 py-1 border rounded bg-[var(--surface)]"
                />
                <input
                  type="text"
                  dir="ltr"
                  placeholder={t('newCategoryEnPlaceholder')}
                  value={newCatEn}
                  onChange={(e) => setNewCatEn(e.target.value)}
                  className="px-2.5 py-1 border rounded bg-[var(--surface)]"
                />
                <button
                  type="button"
                  onClick={handleCreateCategory}
                  className="px-3 py-1 rounded bg-[var(--accent)] text-white cursor-pointer"
                >
                  {t('createCategorySubmit')}
                </button>
              </div>
            )}

            <label className="flex items-center gap-2 pt-1 cursor-pointer">
              <input
                type="checkbox"
                disabled={visibility !== 'public'}
                checked={visibility === 'public' && isFeatured}
                onChange={(e) => setIsFeatured(e.target.checked)}
              />
              <span
                className={
                  visibility !== 'public' ? 'opacity-50' : 'font-medium'
                }
              >
                {t('featuredLabel')}
              </span>
            </label>

            {/* Drawer Attachments List (Phase 3 Final §7.3 & Phase 4 §1.3) */}
            <div className="pt-3 border-t border-[var(--border)] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[var(--text-muted)]">
                  📎 {t('attachmentsDrawerTitle')} (
                  {formatAppNumber(attachments.length, locale)})
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => drawerAttachInputRef.current?.click()}
                  className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--bg)] text-[var(--accent)] hover:border-[var(--accent)] font-medium cursor-pointer"
                >
                  {t('addAttachmentBtn')}
                </button>
                <input
                  ref={drawerAttachInputRef}
                  type="file"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    setBusy(true);
                    setErrorMsg(null);
                    try {
                      const form = new FormData();
                      form.append('file', file);
                      const res = await fetch('/api/admin/media', {
                        method: 'POST',
                        body: form,
                      });
                      const data = await res.json();
                      if (!res.ok) {
                        setErrorMsg(
                          data.error?.message ?? 'Attachment upload failed.'
                        );
                        return;
                      }
                      const asset = data.asset as UploadedMediaInfo;
                      setAttachments((prev) =>
                        prev.some((p) => p.id === asset.id)
                          ? prev
                          : [
                              ...prev,
                              { ...asset, sort_order: prev.length },
                            ]
                      );
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              </div>

              {attachments.length === 0 ? (
                <p className="text-[var(--text-muted)]">{t('noAttachments')}</p>
              ) : (
                <ul className="divide-y divide-[var(--border)] border border-[var(--border)] rounded bg-[var(--bg)]">
                  {attachments.map((att) => (
                    <li
                      key={att.id}
                      className="px-3 py-2 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span>📄</span>
                        <span dir="auto" className="font-medium truncate">
                          {att.original_filename}
                        </span>
                        <span className="font-mono text-[var(--text-muted)] shrink-0">
                          ({formatBytesLabel(att.size_bytes, locale)})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setAttachments((prev) =>
                            prev.filter((item) => item.id !== att.id)
                          )
                        }
                        className="px-2 py-0.5 text-[var(--danger)] hover:bg-[var(--surface)] rounded cursor-pointer"
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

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
        </>
      )}

      {/* CodeMirror 6 Authoring + Live Server-Rendered Split Preview */}
      <div
        className={
          viewMode === 'split'
            ? 'grid grid-cols-1 lg:grid-cols-2 gap-6 items-start'
            : 'space-y-6'
        }
      >
        {(viewMode === 'write' || viewMode === 'split') && (
          <div className="space-y-1.5">
            {!focusMode && (
              <label className="block text-xs font-medium text-[var(--text-muted)]">
                {t('contentLabel')}
              </label>
            )}
            <MarkdownCodeMirror
              value={contentMd}
              onChange={setContentMd}
              onSaveShortcut={handleManualSnapshot}
              onPublishShortcut={() => handlePublish(false)}
              onCycleViewModeShortcut={cycleViewMode}
              initialDir={dir}
              onDirChange={(nextDir) => setDir(nextDir)}
              onAttachmentUploaded={(asset) =>
                setAttachments((prev) =>
                  prev.some((p) => p.id === asset.id)
                    ? prev
                    : [...prev, { ...asset, sort_order: prev.length }]
                )
              }
              hideToolbar={focusMode}
            />
          </div>
        )}

        {(viewMode === 'split' || viewMode === 'preview') && (
          <div className="space-y-4">
            <label className="block text-xs font-medium text-[var(--text-muted)]">
              {t('modePreview')} (
              {lang === 'ar' ? t('langOptionAr') : t('langOptionEn')})
            </label>

            <div className="p-6 border border-[var(--border)] rounded-[4px] bg-[var(--bg)] space-y-6 min-h-[480px]">
              <TableOfContentsView
                toc={previewToc}
                titleLabel={t('tocTitle')}
                minHeadings={2}
              />

              <ArticleContentView
                html={previewHtml}
                lang={lang}
                dir={dir}
                copyLabel={t('copyCode')}
                copiedLabel={t('copiedCode')}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
