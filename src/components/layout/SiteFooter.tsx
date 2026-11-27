import React from 'react';

interface SiteFooterProps {
  siteName: string;
}

export function SiteFooter({ siteName }: SiteFooterProps) {
  const year = new Date().getUTCFullYear();

  return (
    <footer className="site-footer no-print border-t border-[var(--border)] mt-6 py-5 text-[13px] leading-relaxed text-[var(--text-muted)]">
      <div className="app-layout-container mx-auto px-4 sm:px-6 lg:px-8">
        <p>
          <bdi dir="ltr">© {year}</bdi> {siteName}
        </p>
      </div>
    </footer>
  );
}
