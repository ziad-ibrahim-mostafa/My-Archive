import React from 'react';

export default function Loading() {
  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className="w-full space-y-8 animate-pulse"
    >
      <div className="space-y-3 border-b border-[var(--border)] pb-6">
        <div className="h-7 w-48 rounded-[4px] bg-[var(--surface)]" />
        <div className="h-4 w-96 max-w-full rounded-[4px] bg-[var(--surface)]" />
      </div>
      <div className="space-y-4">
        <div className="h-24 w-full rounded-[4px] bg-[var(--surface)]/70" />
        <div className="h-24 w-full rounded-[4px] bg-[var(--surface)]/70" />
        <div className="h-24 w-full rounded-[4px] bg-[var(--surface)]/70" />
      </div>
    </div>
  );
}
