'use client';

import React, { useState } from 'react';

interface Props {
  articleId: string;
  initialFavorited: boolean;
  addLabel: string;
  removeLabel: string;
  errorLabel: string;
}

/** Admin-only favorite toggle (readers get a read-only badge rendered server-side). */
export function FavoriteToggleButton({
  articleId,
  initialFavorited,
  addLabel,
  removeLabel,
  errorLabel,
}: Props) {
  const [favorited, setFavorited] = useState(initialFavorited);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function toggle() {
    if (busy) return;
    const next = !favorited;
    setBusy(true);
    setError(false);
    setFavorited(next); // optimistic
    try {
      const res = await fetch(`/api/favorites/${articleId}`, {
        method: next ? 'PUT' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setFavorited(!next);
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={toggle}
        disabled={busy}
        aria-pressed={favorited}
        className={`px-3 py-1.5 rounded-[4px] border font-medium cursor-pointer transition-colors disabled:opacity-60 ${
          favorited
            ? 'border-[var(--accent)] text-[var(--accent)] bg-[var(--surface)]'
            : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]'
        }`}
      >
        {favorited ? removeLabel : addLabel}
      </button>
      {error && (
        <span role="alert" className="text-[var(--danger)]">
          {errorLabel}
        </span>
      )}
    </span>
  );
}
