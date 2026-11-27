'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { startAuthentication } from '@simplewebauthn/browser';
import { useTranslations } from 'next-intl';
import { formatAppDate, formatAppNumber, type AppLocale } from '@/lib/i18n/config';
import type { ArticleRecord } from '@/lib/services/articles';
import { AdminSubNav } from '@/components/admin/AdminSubNav';

interface Props {
  locale: AppLocale;
  initialTrash: ArticleRecord[];
}

export function TrashClient({ locale, initialTrash }: Props) {
  const t = useTranslations('trash');
  const router = useRouter();

  const [trashList, setTrashList] = useState<ArticleRecord[]>(initialTrash);
  const [confirmDeleteTarget, setConfirmDeleteTarget] =
    useState<ArticleRecord | null>(null);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const [typedTitle, setTypedTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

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

  async function handleRestore(articleId: string) {
    setBusy(true);
    setErrorMsg(null);
    try {
      let res = await fetch(`/api/admin/articles/${articleId}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      let data = await res.json();

      if (res.status === 403 && data.error?.code === 'STEP_UP_REQUIRED') {
        const ok = await performStepUp();
        if (!ok) return;
        res = await fetch(`/api/admin/articles/${articleId}/restore`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        data = await res.json();
      }

      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Restore failed.');
        return;
      }

      setTrashList((prev) => prev.filter((a) => a.id !== articleId));
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleEmptyTrash() {
    setBusy(true);
    setErrorMsg(null);
    try {
      let res = await fetch('/api/admin/trash', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      let data = await res.json();

      if (res.status === 403 && data.error?.code === 'STEP_UP_REQUIRED') {
        const ok = await performStepUp();
        if (!ok) return;
        res = await fetch('/api/admin/trash', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        data = await res.json();
      }

      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Empty trash failed.');
        return;
      }

      setTrashList([]);
      setConfirmEmptyTrash(false);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handlePermanentDelete() {
    if (
      !confirmDeleteTarget ||
      typedTitle.trim() !== confirmDeleteTarget.title.trim()
    ) {
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      let res = await fetch(
        `/api/admin/articles/${confirmDeleteTarget.id}`,
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }
      );
      let data = await res.json();

      if (res.status === 403 && data.error?.code === 'STEP_UP_REQUIRED') {
        const ok = await performStepUp();
        if (!ok) return;
        res = await fetch(
          `/api/admin/articles/${confirmDeleteTarget.id}`,
          {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          }
        );
        data = await res.json();
      }

      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Permanent delete failed.');
        return;
      }

      const deletedId = confirmDeleteTarget.id;
      setTrashList((prev) => prev.filter((a) => a.id !== deletedId));
      setConfirmDeleteTarget(null);
      setTypedTitle('');
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-8 max-w-4xl">
      <AdminSubNav
        activeTab="trash"
        locale={locale}
        trashCount={trashList.length}
      />

      <div className="border-b border-[var(--border)] pb-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
          <p className="text-sm text-[var(--text-muted)] leading-relaxed">
            {t('subtitle')}
          </p>
        </div>
        {trashList.length > 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setConfirmEmptyTrash(true);
              setConfirmDeleteTarget(null);
            }}
            className="px-3.5 py-2 text-xs font-medium rounded-[4px] border border-[var(--danger)] text-[var(--danger)] cursor-pointer hover:bg-[var(--surface)] shrink-0"
          >
            {t('emptyTrashBtn')}
          </button>
        )}
      </div>

      {errorMsg && (
        <div className="p-3 text-xs border border-[var(--danger)] rounded-[4px] bg-[var(--surface)] text-[var(--danger)] font-medium">
          {errorMsg}
        </div>
      )}

      {confirmEmptyTrash && (
        <div className="p-5 border-2 border-[var(--danger)] rounded-[4px] bg-[var(--surface)] space-y-4">
          <h2 className="text-base font-semibold text-[var(--danger)]">
            {t('confirmEmptyTrashTitle')}
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            {t('confirmEmptyTrashHint', {
              count: formatAppNumber(trashList.length, locale),
            })}
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={handleEmptyTrash}
              className="px-4 py-2 text-xs font-medium rounded-[4px] bg-[var(--danger)] text-white cursor-pointer disabled:opacity-40"
            >
              {t('confirmEmptyTrashSubmit')}
            </button>
            <button
              type="button"
              onClick={() => setConfirmEmptyTrash(false)}
              className="px-3 py-2 text-xs rounded-[4px] border border-[var(--border)] bg-[var(--bg)] cursor-pointer"
            >
              {t('cancelBtn')}
            </button>
          </div>
        </div>
      )}

      {/* Typed Confirmation Dialog for Permanent Deletion (Phase 3 §2.5) */}
      {confirmDeleteTarget && (
        <div className="p-5 border-2 border-[var(--danger)] rounded-[4px] bg-[var(--surface)] space-y-4">
          <h2 className="text-base font-semibold text-[var(--danger)]">
            {t('confirmPermanentTitle')}
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            {t('confirmPermanentHint')}
          </p>
          <p className="p-2 border border-[var(--border)] rounded bg-[var(--bg)] font-semibold text-sm select-all">
            {confirmDeleteTarget.title}
          </p>
          <input
            type="text"
            dir="auto"
            value={typedTitle}
            onChange={(e) => setTypedTitle(e.target.value)}
            placeholder={confirmDeleteTarget.title}
            className="w-full px-3 py-2 text-sm border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
          />
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={
                busy ||
                typedTitle.trim() !== confirmDeleteTarget.title.trim()
              }
              onClick={handlePermanentDelete}
              className="px-4 py-2 text-xs font-medium rounded-[4px] bg-[var(--danger)] text-white cursor-pointer disabled:opacity-40"
            >
              {t('confirmPermanentSubmit')}
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmDeleteTarget(null);
                setTypedTitle('');
              }}
              className="px-3 py-2 text-xs rounded-[4px] border border-[var(--border)] bg-[var(--bg)] cursor-pointer"
            >
              {t('cancelBtn')}
            </button>
          </div>
        </div>
      )}

      <div className="border border-[var(--border)] rounded-[4px] divide-y divide-[var(--border)]">
        {trashList.length === 0 ? (
          <div className="p-8 text-center text-sm text-[var(--text-muted)]">
            {t('empty')}
          </div>
        ) : (
          trashList.map((art) => (
            <div
              key={art.id}
              className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="space-y-1">
                <p className="font-semibold text-base" dir="auto">
                  {art.title}
                </p>
                <p className="text-xs font-mono text-[var(--text-muted)]">
                  /{art.slug} · v{art.version} · {t('deletedAtLabel')}:{' '}
                  {art.deleted_at
                    ? formatAppDate(art.deleted_at, locale)
                    : '—'}
                </p>
              </div>

              <div className="flex items-center gap-2.5 text-xs">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleRestore(art.id)}
                  className="px-3 py-1.5 rounded-[4px] bg-[var(--accent)] text-white font-medium cursor-pointer hover:opacity-90"
                >
                  {t('restoreBtn')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirmDeleteTarget(art);
                    setTypedTitle('');
                  }}
                  className="px-3 py-1.5 rounded-[4px] border border-[var(--danger)] text-[var(--danger)] cursor-pointer hover:bg-[var(--surface)]"
                >
                  {t('permanentDeleteBtn')}
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
