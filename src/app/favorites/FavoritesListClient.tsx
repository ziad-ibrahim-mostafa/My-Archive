'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { formatAppDate, type AppLocale } from '@/lib/i18n/config';
import type { FavoriteItem } from '@/lib/services/favorites';

interface Labels {
  unlistedBadge: string;
  draftBadge: string;
  privateBadge: string;
  notePlaceholder: string;
  noteLabel: string;
  noteSave: string;
  noteSaved: string;
  remove: string;
  error: string;
}

interface Props {
  locale: AppLocale;
  isAdmin: boolean;
  initialItems: FavoriteItem[];
  labels: Labels;
}

export function FavoritesListClient({
  locale,
  isAdmin,
  initialItems,
  labels,
}: Props) {
  const router = useRouter();
  const [items, setItems] = useState(initialItems);
  const [notes, setNotes] = useState<Record<string, string>>(
    Object.fromEntries(initialItems.map((i) => [i.article_id, i.note]))
  );
  const [status, setStatus] = useState<Record<string, 'saved' | 'error' | 'busy'>>({});

  async function saveNote(id: string) {
    setStatus((s) => ({ ...s, [id]: 'busy' }));
    try {
      const res = await fetch(`/api/favorites/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: notes[id] ?? '' }),
      });
      if (!res.ok) throw new Error();
      setStatus((s) => ({ ...s, [id]: 'saved' }));
    } catch {
      setStatus((s) => ({ ...s, [id]: 'error' }));
    }
  }

  async function remove(id: string) {
    setStatus((s) => ({ ...s, [id]: 'busy' }));
    try {
      const res = await fetch(`/api/favorites/${id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) throw new Error();
      setItems((prev) => prev.filter((i) => i.article_id !== id));
      router.refresh();
    } catch {
      setStatus((s) => ({ ...s, [id]: 'error' }));
    }
  }

  return (
    <ul className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-[4px] bg-[var(--surface)]">
      {items.map((item) => {
        const href =
          item.visibility === 'unlisted' && item.unlisted_token
            ? `/u/${item.unlisted_token}`
            : item.status === 'draft'
              ? `/admin/articles/${item.article_id}`
              : `/articles/${item.slug}`;
        const cat =
          locale === 'ar' ? item.category_name_ar : item.category_name_en;
        const st = status[item.article_id];

        return (
          <li key={item.article_id} className="p-5 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={href}
                dir="auto"
                className="text-lg font-semibold hover:text-[var(--accent)] transition-colors"
              >
                {item.title}
              </Link>
              {item.visibility === 'unlisted' && (
                <span className="px-2 py-0.5 text-xs rounded border border-[var(--border)] bg-[var(--bg)]">
                  {labels.unlistedBadge}
                </span>
              )}
              {item.visibility === 'private' && (
                <span className="px-2 py-0.5 text-xs rounded border border-[var(--border)] bg-[var(--bg)]">
                  {labels.privateBadge}
                </span>
              )}
              {item.status === 'draft' && (
                <span className="px-2 py-0.5 text-xs rounded border border-[var(--border)] bg-[var(--bg)]">
                  {labels.draftBadge}
                </span>
              )}
            </div>

            <div className="text-xs text-[var(--text-muted)] font-mono flex flex-wrap gap-2">
              <span>{formatAppDate(item.published_at, locale)}</span>
              {cat && (
                <>
                  <span>·</span>
                  <span className="font-sans">{cat}</span>
                </>
              )}
            </div>

            {item.excerpt && (
              <p
                dir="auto"
                className="text-sm text-[var(--text-muted)] leading-relaxed"
              >
                {item.excerpt}
              </p>
            )}

            {isAdmin ? (
              <div className="space-y-2">
                <label className="sr-only" htmlFor={`note-${item.article_id}`}>
                  {labels.noteLabel}
                </label>
                <textarea
                  id={`note-${item.article_id}`}
                  dir="auto"
                  rows={2}
                  maxLength={500}
                  value={notes[item.article_id] ?? ''}
                  placeholder={labels.notePlaceholder}
                  onChange={(e) => {
                    setNotes((n) => ({ ...n, [item.article_id]: e.target.value }));
                    setStatus((s) => {
                      const { [item.article_id]: _drop, ...rest } = s;
                      void _drop;
                      return rest;
                    });
                  }}
                  className="w-full text-sm p-2 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] focus:outline-none focus:border-[var(--accent)]"
                />
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    disabled={st === 'busy'}
                    onClick={() => saveNote(item.article_id)}
                    className="px-3 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
                  >
                    {labels.noteSave}
                  </button>
                  <button
                    type="button"
                    disabled={st === 'busy'}
                    onClick={() => remove(item.article_id)}
                    className="px-3 py-1.5 rounded-[4px] border border-[var(--border)] text-[var(--danger)] cursor-pointer hover:bg-[var(--bg)] disabled:opacity-50"
                  >
                    {labels.remove}
                  </button>
                  {st === 'saved' && (
                    <span className="text-[var(--accent)]">{labels.noteSaved}</span>
                  )}
                  {st === 'error' && (
                    <span role="alert" className="text-[var(--danger)]">
                      {labels.error}
                    </span>
                  )}
                </div>
              </div>
            ) : (
              item.note && (
                <p
                  dir="auto"
                  className="text-sm border-s-2 border-[var(--accent)] ps-3 text-[var(--text)]"
                >
                  {item.note}
                </p>
              )
            )}
          </li>
        );
      })}
    </ul>
  );
}
