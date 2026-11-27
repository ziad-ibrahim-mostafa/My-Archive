'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  formatAppNumber,
  formatArticlesCountLabel,
  type AppLocale,
} from '@/lib/i18n/config';
import type {
  AdminCategoryRecord,
  AdminTagRecord,
} from '@/lib/services/taxonomy';
import { AdminSubNav } from '@/components/admin/AdminSubNav';

interface Props {
  locale: AppLocale;
  initialCategories: AdminCategoryRecord[];
  initialTags: AdminTagRecord[];
}

export function TaxonomyClient({
  locale,
  initialCategories,
  initialTags,
}: Props) {
  const t = useTranslations('taxonomy');
  const router = useRouter();

  const [categories, setCategories] =
    useState<AdminCategoryRecord[]>(initialCategories);
  const [tags, setTags] = useState<AdminTagRecord[]>(initialTags);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Create Category form state
  const [showNewCat, setShowNewCat] = useState(false);
  const [newCatAr, setNewCatAr] = useState('');
  const [newCatEn, setNewCatEn] = useState('');
  const [newCatSlug, setNewCatSlug] = useState('');
  const [newCatDescAr, setNewCatDescAr] = useState('');
  const [newCatDescEn, setNewCatDescEn] = useState('');
  const [newCatOrder, setNewCatOrder] = useState('0');

  // Edit Category state
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editCatAr, setEditCatAr] = useState('');
  const [editCatEn, setEditCatEn] = useState('');
  const [editCatSlug, setEditCatSlug] = useState('');
  const [editCatDescAr, setEditCatDescAr] = useState('');
  const [editCatDescEn, setEditCatDescEn] = useState('');
  const [editCatOrder, setEditCatOrder] = useState('0');

  // Safe Delete Category state (with article reassignment)
  const [deletingCat, setDeletingCat] = useState<AdminCategoryRecord | null>(
    null
  );
  const [moveToCatId, setMoveToCatId] = useState<string>('__NULL__');

  // Create Tag state
  const [newTagName, setNewTagName] = useState('');

  // Rename Tag state
  const [renamingTagId, setRenamingTagId] = useState<string | null>(null);
  const [renameTagVal, setRenameTagVal] = useState('');

  // Merge Tag state
  const [mergingTagId, setMergingTagId] = useState<string | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState<string>('');

  // Delete Tag confirmation
  const [confirmDeleteTagId, setConfirmDeleteTagId] = useState<string | null>(
    null
  );

  async function refreshTaxonomy() {
    const [catRes, tagRes] = await Promise.all([
      fetch('/api/admin/categories', { cache: 'no-store' }),
      fetch('/api/admin/tags', { cache: 'no-store' }),
    ]);
    if (catRes.ok) {
      const data = (await catRes.json()) as {
        categories: AdminCategoryRecord[];
      };
      setCategories(data.categories);
    }
    if (tagRes.ok) {
      const data = (await tagRes.json()) as { tags: AdminTagRecord[] };
      setTags(data.tags);
    }
  }

  async function handleCreateCategory(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin/categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nameAr: newCatAr,
          nameEn: newCatEn,
          slug: newCatSlug.trim() || undefined,
          descriptionAr: newCatDescAr,
          descriptionEn: newCatDescEn,
          sortOrder: Number.parseInt(newCatOrder, 10) || 0,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Failed to create category.');
        return;
      }

      setNewCatAr('');
      setNewCatEn('');
      setNewCatSlug('');
      setNewCatDescAr('');
      setNewCatDescEn('');
      setNewCatOrder('0');
      setShowNewCat(false);
      setStatusMsg(t('msgCategoryCreated'));
      await refreshTaxonomy();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  function startEditCategory(cat: AdminCategoryRecord) {
    setEditingCatId(cat.id);
    setEditCatAr(cat.name_ar);
    setEditCatEn(cat.name_en);
    setEditCatSlug(cat.slug);
    setEditCatDescAr(cat.description_ar);
    setEditCatDescEn(cat.description_en);
    setEditCatOrder(String(cat.sort_order));
  }

  async function handleSaveCategory(catId: string) {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/admin/categories/${catId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nameAr: editCatAr,
          nameEn: editCatEn,
          slug: editCatSlug,
          descriptionAr: editCatDescAr,
          descriptionEn: editCatDescEn,
          sortOrder: Number.parseInt(editCatOrder, 10) || 0,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Failed to update category.');
        return;
      }

      setEditingCatId(null);
      setStatusMsg(t('msgCategoryUpdated'));
      await refreshTaxonomy();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleMoveCategoryOrder(idx: number, direction: -1 | 1) {
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= categories.length) return;

    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const reordered = [...categories];
      const [moved] = reordered.splice(idx, 1);
      reordered.splice(targetIdx, 0, moved!);

      for (let i = 0; i < reordered.length; i++) {
        const cat = reordered[i]!;
        if (cat.sort_order !== i) {
          await fetch(`/api/admin/categories/${cat.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sortOrder: i }),
          });
        }
      }
      setStatusMsg(t('msgCategoryUpdated'));
      await refreshTaxonomy();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteCategory(
    cat: AdminCategoryRecord,
    moveTarget?: string | null
  ) {
    if (cat.total_article_count > 0 && moveTarget === undefined) {
      setDeletingCat(cat);
      setMoveToCatId('__NULL__');
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/admin/categories/${cat.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          cat.total_article_count > 0
            ? {
                moveToCategoryId:
                  moveTarget === '__NULL__' ? null : moveTarget,
              }
            : {}
        ),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Failed to delete category.');
        return;
      }

      setDeletingCat(null);
      setStatusMsg(t('msgCategoryDeleted'));
      await refreshTaxonomy();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateTag(e: React.FormEvent) {
    e.preventDefault();
    if (!newTagName.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin/tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newTagName }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Failed to create tag.');
        return;
      }

      setNewTagName('');
      setStatusMsg(t('msgTagCreated'));
      await refreshTaxonomy();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleRenameTag(tagId: string) {
    if (!renameTagVal.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/admin/tags/${tagId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: renameTagVal }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Failed to rename tag.');
        return;
      }

      setRenamingTagId(null);
      setRenameTagVal('');
      setStatusMsg(t('msgTagRenamed'));
      await refreshTaxonomy();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleMergeTag(sourceTagId: string) {
    if (!mergeTargetId) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/admin/tags/${sourceTagId}/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetTagId: mergeTargetId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Failed to merge tag.');
        return;
      }

      setMergingTagId(null);
      setMergeTargetId('');
      setStatusMsg(t('msgTagMerged'));
      await refreshTaxonomy();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteTag(tagId: string) {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/admin/tags/${tagId}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Failed to delete tag.');
        return;
      }

      setConfirmDeleteTagId(null);
      setStatusMsg(t('msgTagDeleted'));
      await refreshTaxonomy();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-10 w-full">
      <AdminSubNav activeTab="taxonomy" locale={locale} />

      {/* Page Header */}
      <header className="border-b border-[var(--border)] pb-6 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          {t('adminTitle')}
        </h1>
        <p className="text-sm text-[var(--text-muted)] leading-relaxed">
          {t('adminSubtitle')}
        </p>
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

      {/* Categories Section */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-base font-semibold">
            {t('categoriesSection')} ({formatAppNumber(categories.length, locale)})
          </h2>

          <button
            type="button"
            onClick={() => setShowNewCat((prev) => !prev)}
            className="px-3.5 py-1.5 text-xs font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer hover:opacity-90"
          >
            {showNewCat ? t('cancelBtn') : t('addCategoryBtn')}
          </button>
        </div>

        {showNewCat && (
          <form
            onSubmit={handleCreateCategory}
            className="p-4 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs"
          >
            <div className="space-y-1">
              <label className="block font-medium text-[var(--text-muted)]">
                {t('nameArLabel')}
              </label>
              <input
                type="text"
                required
                dir="rtl"
                value={newCatAr}
                onChange={(e) => setNewCatAr(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
              />
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-[var(--text-muted)]">
                {t('nameEnLabel')}
              </label>
              <input
                type="text"
                required
                dir="ltr"
                value={newCatEn}
                onChange={(e) => setNewCatEn(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
              />
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-[var(--text-muted)]">
                {t('slugOptionalLabel')}
              </label>
              <input
                type="text"
                dir="ltr"
                value={newCatSlug}
                onChange={(e) => setNewCatSlug(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)] font-mono"
              />
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-[var(--text-muted)]">
                {t('sortOrderLabel')}
              </label>
              <input
                type="number"
                dir="ltr"
                value={newCatOrder}
                onChange={(e) => setNewCatOrder(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)] font-mono"
              />
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-[var(--text-muted)]">
                {t('descArLabel')}
              </label>
              <input
                type="text"
                dir="rtl"
                value={newCatDescAr}
                onChange={(e) => setNewCatDescAr(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
              />
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-[var(--text-muted)]">
                {t('descEnLabel')}
              </label>
              <input
                type="text"
                dir="ltr"
                value={newCatDescEn}
                onChange={(e) => setNewCatDescEn(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
              />
            </div>

            <div className="sm:col-span-2 flex justify-end gap-2 pt-1">
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-1.5 rounded-[4px] bg-[var(--accent)] text-white font-medium cursor-pointer"
              >
                {t('saveBtn')}
              </button>
            </div>
          </form>
        )}

        {/* Reassign Modal Banner when deleting a non-empty category */}
        {deletingCat && (
          <div className="p-4 border-2 border-[var(--danger)] rounded-[4px] bg-[var(--surface)] space-y-3 text-xs">
            <p className="font-semibold text-[var(--danger)]">
              {t('reassignPrompt', {
                count: formatAppNumber(deletingCat.total_article_count, locale),
              })}{' '}
              ({locale === 'ar' ? deletingCat.name_ar : deletingCat.name_en})
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <select
                value={moveToCatId}
                onChange={(e) => setMoveToCatId(e.target.value)}
                className="px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
              >
                <option value="__NULL__">{t('uncategorizedOption')}</option>
                {categories
                  .filter((c) => c.id !== deletingCat.id)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {locale === 'ar' ? c.name_ar : c.name_en} (/{c.slug})
                    </option>
                  ))}
              </select>

              <button
                type="button"
                disabled={busy}
                onClick={() => handleDeleteCategory(deletingCat, moveToCatId)}
                className="px-3.5 py-1.5 rounded-[4px] bg-[var(--danger)] text-white font-medium cursor-pointer"
              >
                {t('confirmDeleteCategoryBtn')}
              </button>

              <button
                type="button"
                onClick={() => setDeletingCat(null)}
                className="px-3 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] cursor-pointer"
              >
                {t('cancelBtn')}
              </button>
            </div>
          </div>
        )}

        <div className="border border-[var(--border)] rounded-[4px] divide-y divide-[var(--border)]">
          {categories.map((cat, idx) => {
            const isEditing = editingCatId === cat.id;

            return (
              <div key={cat.id} className="p-4 space-y-3">
                {isEditing ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <input
                      type="text"
                      dir="rtl"
                      value={editCatAr}
                      onChange={(e) => setEditCatAr(e.target.value)}
                      placeholder={t('nameArLabel')}
                      className="px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
                    />
                    <input
                      type="text"
                      dir="ltr"
                      value={editCatEn}
                      onChange={(e) => setEditCatEn(e.target.value)}
                      placeholder={t('nameEnLabel')}
                      className="px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
                    />
                    <input
                      type="text"
                      dir="ltr"
                      value={editCatSlug}
                      onChange={(e) => setEditCatSlug(e.target.value)}
                      placeholder={t('slugOptionalLabel')}
                      className="px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)] font-mono"
                    />
                    <input
                      type="number"
                      dir="ltr"
                      value={editCatOrder}
                      onChange={(e) => setEditCatOrder(e.target.value)}
                      placeholder={t('sortOrderLabel')}
                      className="px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)] font-mono"
                    />
                    <input
                      type="text"
                      dir="rtl"
                      value={editCatDescAr}
                      onChange={(e) => setEditCatDescAr(e.target.value)}
                      placeholder={t('descArLabel')}
                      className="px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
                    />
                    <input
                      type="text"
                      dir="ltr"
                      value={editCatDescEn}
                      onChange={(e) => setEditCatDescEn(e.target.value)}
                      placeholder={t('descEnLabel')}
                      className="px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
                    />
                    <div className="sm:col-span-2 flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleSaveCategory(cat.id)}
                        className="px-3.5 py-1.5 rounded-[4px] bg-[var(--accent)] text-white font-medium cursor-pointer"
                      >
                        {t('saveBtn')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingCatId(null)}
                        className="px-3 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] cursor-pointer"
                      >
                        {t('cancelBtn')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-base">
                          {cat.name_ar} / {cat.name_en}
                        </span>
                        <span
                          dir="ltr"
                          className="text-xs font-mono text-[var(--text-muted)]"
                        >
                          /{cat.slug}
                        </span>
                        <span className="px-2 py-0.5 text-xs rounded border border-[var(--border)] bg-[var(--surface)]">
                          {formatArticlesCountLabel(cat.article_count, locale)}
                        </span>
                      </div>
                      {(cat.description_ar || cat.description_en) && (
                        <p className="text-xs text-[var(--text-muted)]">
                          {locale === 'ar'
                            ? cat.description_ar || cat.description_en
                            : cat.description_en || cat.description_ar}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs shrink-0">
                      <button
                        type="button"
                        disabled={busy || idx === 0}
                        onClick={() => handleMoveCategoryOrder(idx, -1)}
                        className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--surface)] cursor-pointer disabled:opacity-40"
                      >
                        {t('moveUpLabel')}
                      </button>
                      <button
                        type="button"
                        disabled={busy || idx === categories.length - 1}
                        onClick={() => handleMoveCategoryOrder(idx, 1)}
                        className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--surface)] cursor-pointer disabled:opacity-40"
                      >
                        {t('moveDownLabel')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => startEditCategory(cat)}
                        className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] cursor-pointer"
                      >
                        {t('editBtn')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleDeleteCategory(cat)}
                        className="px-2.5 py-1 rounded border border-[var(--border)] text-[var(--danger)] cursor-pointer hover:bg-[var(--surface)]"
                      >
                        {t('deleteBtn')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Tags Section */}
      <section className="space-y-4 pt-4 border-t border-[var(--border)]">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <h2 className="text-base font-semibold">
            {t('tagsSection')} ({formatAppNumber(tags.length, locale)})
          </h2>

          <form onSubmit={handleCreateTag} className="flex items-center gap-2">
            <input
              type="text"
              dir="auto"
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              placeholder={t('tagNamePlaceholder')}
              className="px-3 py-1.5 text-xs border border-[var(--border)] rounded-[4px] bg-[var(--bg)] w-56"
            />
            <button
              type="submit"
              disabled={busy || !newTagName.trim()}
              className="px-3.5 py-1.5 text-xs font-medium rounded-[4px] bg-[var(--accent)] text-white cursor-pointer disabled:opacity-50"
            >
              {t('addTagBtn')}
            </button>
          </form>
        </div>

        <div className="border border-[var(--border)] rounded-[4px] divide-y divide-[var(--border)]">
          {tags.map((tg) => {
            const isRenaming = renamingTagId === tg.id;
            const isMerging = mergingTagId === tg.id;
            const isConfirmDelete = confirmDeleteTagId === tg.id;

            return (
              <div key={tg.id} className="p-4 space-y-3 text-xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span dir="auto" className="text-sm font-semibold">
                      <bdi>{tg.name}</bdi>
                    </span>
                    <span
                      dir="ltr"
                      className="font-mono text-[var(--text-muted)]"
                    >
                      /{tg.slug}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-[6px] bg-[var(--surface)]/80 text-[var(--text-muted)]">
                      {formatArticlesCountLabel(tg.article_count, locale)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setRenamingTagId(isRenaming ? null : tg.id);
                        setRenameTagVal(tg.name);
                        setMergingTagId(null);
                        setConfirmDeleteTagId(null);
                      }}
                      className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      {t('renameBtn')}
                    </button>

                    {tags.length > 1 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setMergingTagId(isMerging ? null : tg.id);
                          const firstOther = tags.find((o) => o.id !== tg.id);
                          setMergeTargetId(firstOther?.id ?? '');
                          setRenamingTagId(null);
                          setConfirmDeleteTagId(null);
                        }}
                        className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] cursor-pointer"
                      >
                        {t('mergeBtn')}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (tg.article_count === 0) {
                          void handleDeleteTag(tg.id);
                        } else {
                          setConfirmDeleteTagId(isConfirmDelete ? null : tg.id);
                          setRenamingTagId(null);
                          setMergingTagId(null);
                        }
                      }}
                      className="px-2.5 py-1 rounded border border-[var(--border)] text-[var(--danger)] cursor-pointer hover:bg-[var(--surface)]"
                    >
                      {t('deleteBtn')}
                    </button>
                  </div>
                </div>

                {isRenaming && (
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border)]">
                    <input
                      type="text"
                      dir="auto"
                      value={renameTagVal}
                      onChange={(e) => setRenameTagVal(e.target.value)}
                      className="px-2.5 py-1 border border-[var(--border)] rounded-[4px] bg-[var(--bg)] w-56"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRenameTag(tg.id)}
                      className="px-3 py-1 rounded-[4px] bg-[var(--accent)] text-white cursor-pointer"
                    >
                      {t('saveBtn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenamingTagId(null)}
                      className="px-3 py-1 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] cursor-pointer"
                    >
                      {t('cancelBtn')}
                    </button>
                  </div>
                )}

                {isMerging && (
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border)]">
                    <span className="text-[var(--text-muted)]">
                      {t('mergeIntoLabel')}
                    </span>
                    <select
                      value={mergeTargetId}
                      onChange={(e) => setMergeTargetId(e.target.value)}
                      className="px-2.5 py-1 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
                    >
                      {tags
                        .filter((o) => o.id !== tg.id)
                        .map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name} ({formatAppNumber(o.article_count, locale)})
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy || !mergeTargetId}
                      onClick={() => handleMergeTag(tg.id)}
                      className="px-3 py-1 rounded-[4px] bg-[var(--accent)] text-white cursor-pointer"
                    >
                      {t('confirmMergeBtn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setMergingTagId(null)}
                      className="px-3 py-1 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] cursor-pointer"
                    >
                      {t('cancelBtn')}
                    </button>
                  </div>
                )}

                {isConfirmDelete && (
                  <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[var(--danger)] text-[var(--danger)]">
                    <span>
                      {t('confirmDeleteTagText', {
                        count: formatAppNumber(tg.article_count, locale),
                      })}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDeleteTag(tg.id)}
                      className="px-3 py-1 rounded-[4px] bg-[var(--danger)] text-white cursor-pointer"
                    >
                      {t('deleteBtn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteTagId(null)}
                      className="px-3 py-1 rounded-[4px] border border-[var(--border)] text-[var(--text)] bg-[var(--surface)] cursor-pointer"
                    >
                      {t('cancelBtn')}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
