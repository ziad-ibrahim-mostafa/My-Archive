'use client';

import React, { useState } from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import { useTranslations } from 'next-intl';
import {
  formatAppDate,
  formatAppNumber,
  type AppLocale,
} from '@/lib/i18n/config';
import type { BackupStatusRecord } from '@/lib/services/export';
import type { MediaReconciliationSummary } from '@/lib/services/media';
import { AdminSubNav } from '@/components/admin/AdminSubNav';

interface SystemStatusPayload {
  sqliteVersion: string;
  journalMode: string;
  integrityOk: boolean;
  liveArticlesCount: number;
  ftsIndexedCount: number;
  ftsConsistent: boolean;
  mediaSummary: MediaReconciliationSummary;
  backupStatus: BackupStatusRecord;
  isStepUpFresh: boolean;
}

interface Props {
  locale: AppLocale;
  initialStatus: SystemStatusPayload;
}

export function ExportClient({ locale, initialStatus }: Props) {
  const t = useTranslations('export');

  const [status, setStatus] = useState<SystemStatusPayload>(initialStatus);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function performStepUp(): Promise<boolean> {
    try {
      const optRes = await fetch('/api/auth/step-up/options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const optData = await optRes.json();
      if (!optRes.ok) {
        setError(optData.error?.message ?? 'Step-up options failed.');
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
        setError(verData.error?.message ?? 'Step-up verification failed.');
        return false;
      }
      setStatus((prev) => ({ ...prev, isStepUpFresh: true }));
      return true;
    } catch (err) {
      setError(
        err instanceof Error ? `${err.name}: ${err.message}` : String(err)
      );
      return false;
    }
  }

  async function handleDownloadFullArchive() {
    setBusy('export');
    setError(null);
    setMessage(null);
    try {
      let res = await fetch('/api/admin/export/archive', {
        method: 'GET',
        cache: 'no-store',
      });

      if (res.status === 403) {
        const body = await res.json().catch(() => null);
        if (body?.error?.code === 'STEP_UP_REQUIRED') {
          const ok = await performStepUp();
          if (!ok) return;
          res = await fetch('/api/admin/export/archive', {
            method: 'GET',
            cache: 'no-store',
          });
        }
      }

      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        setError(errBody?.error?.message ?? `HTTP ${res.status}`);
        return;
      }

      const blob = await res.blob();
      const cd = res.headers.get('Content-Disposition') ?? '';
      const fnMatch = /filename="([^"]+)"/.exec(cd);
      const filename =
        fnMatch?.[1] ??
        `my-archive-export-${new Date().toISOString().slice(0, 10)}.zip`;

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      setMessage(t('exportSuccessMsg', { filename }));
    } finally {
      setBusy(null);
    }
  }

  async function runSystemAction(
    action: 'backup' | 'restore_drill' | 'maintenance'
  ) {
    setBusy(action);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch('/api/admin/system/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? `HTTP ${res.status}`);
        return;
      }
      setStatus({
        sqliteVersion: data.sqliteVersion,
        journalMode: data.journalMode,
        integrityOk: data.integrityOk,
        liveArticlesCount: data.liveArticlesCount,
        ftsIndexedCount: data.ftsIndexedCount,
        ftsConsistent: data.ftsConsistent,
        mediaSummary: data.mediaSummary,
        backupStatus: data.backupStatus,
        isStepUpFresh: data.isStepUpFresh,
      });

      if (action === 'backup') {
        setMessage(t('backupCreatedMsg'));
      } else if (action === 'restore_drill') {
        setMessage(t('restoreDrillSuccessMsg'));
      } else {
        setMessage(t('maintenanceSuccessMsg'));
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-10 w-full">
      <AdminSubNav activeTab="export" locale={locale} />

      <header className="space-y-2">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">
          {t('title')}
        </h1>
        <p className="text-sm text-[var(--text-muted)] leading-relaxed">
          {t('subtitle')}
        </p>
      </header>

      {message && (
        <div
          role="status"
          className="p-3.5 rounded-[4px] border border-[var(--success)] bg-[var(--surface)] text-xs text-[var(--success)] font-medium"
        >
          ✓ {message}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-[4px] border border-[var(--danger)] bg-[var(--surface)] text-xs text-[var(--danger)] font-medium"
        >
          ✕ {error}
        </div>
      )}

      {/* 1. Full Portable Archive ZIP Export */}
      <section className="p-6 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">{t('zipSectionTitle')}</h2>
          <p className="text-sm text-[var(--text-muted)] leading-relaxed">
            {t('zipSectionDesc')}
          </p>
        </div>

        <div className="text-xs font-mono text-[var(--text-muted)] space-y-1">
          <div>• manifest.json + taxonomy.json + favorites.json</div>
          <div>
            • articles/&lt;slug&gt;/index.md + articles/&lt;slug&gt;/media/*
          </div>
        </div>

        <div className="pt-2">
          <button
            type="button"
            disabled={busy !== null}
            onClick={handleDownloadFullArchive}
            className="px-4 py-2 rounded-[4px] bg-[var(--accent)] text-white text-sm font-medium cursor-pointer hover:opacity-90 disabled:opacity-50"
          >
            {busy === 'export' ? '...' : `⬇ ${t('downloadZipBtn')}`}
          </button>
        </div>
      </section>

      {/* 2. SQLite Hot Backup Snapshot & Restore Drill */}
      <section className="p-6 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">{t('backupSectionTitle')}</h2>
          <p className="text-sm text-[var(--text-muted)] leading-relaxed">
            {t('backupSectionDesc')}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
          <div className="p-3.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)] space-y-1">
            <span className="text-[var(--text-muted)] block">
              {t('lastBackupLabel')}
            </span>
            <span className="font-semibold block">
              {status.backupStatus.lastBackupAt
                ? formatAppDate(status.backupStatus.lastBackupAt, locale)
                : t('neverRun')}
            </span>
          </div>

          <div className="p-3.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)] space-y-1">
            <span className="text-[var(--text-muted)] block">
              {t('lastRestoreDrillLabel')}
            </span>
            <span className="font-semibold block">
              {status.backupStatus.lastRestoreTestAt
                ? formatAppDate(status.backupStatus.lastRestoreTestAt, locale)
                : t('neverRun')}
            </span>
          </div>

          <div className="p-3.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)] space-y-1">
            <span className="text-[var(--text-muted)] block">
              {t('integrityLabel')}
            </span>
            <span className="font-semibold text-[var(--success)] block">
              ✓ SQLite {status.sqliteVersion} ({status.journalMode.toUpperCase()})
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => runSystemAction('backup')}
            className="px-3.5 py-2 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {busy === 'backup' ? '...' : t('runBackupBtn')}
          </button>

          <button
            type="button"
            disabled={busy !== null}
            onClick={() => runSystemAction('restore_drill')}
            className="px-3.5 py-2 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {busy === 'restore_drill' ? '...' : t('runRestoreDrillBtn')}
          </button>

          <button
            type="button"
            disabled={busy !== null}
            onClick={() => runSystemAction('maintenance')}
            className="px-3.5 py-2 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {busy === 'maintenance' ? '...' : t('runMaintenanceBtn')}
          </button>
        </div>

        <p className="text-xs text-[var(--text-muted)] font-mono">
          {t('statsSummary', {
            articles: formatAppNumber(status.liveArticlesCount, locale),
            fts: formatAppNumber(status.ftsIndexedCount, locale),
            media: formatAppNumber(status.mediaSummary.totalAssets, locale),
          })}
        </p>
      </section>
    </div>
  );
}
