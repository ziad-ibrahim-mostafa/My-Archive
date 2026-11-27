import { NextResponse } from 'next/server';
import { runMigrations, verifyDatabaseSetup } from '@/lib/db';
import { listForcedPublicArticles } from '@/lib/services/reading';

export const dynamic = 'force-dynamic';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * RSS 2.0 Feed (`/feed.xml`):
 * - Always built with a forced anonymous context (ignores session cookies).
 * - Includes ONLY published public non-deleted articles.
 * - Carries title, summary (excerpt), publication date, and canonical URL (never full raw Markdown).
 */
export async function GET() {
  runMigrations();
  const report = verifyDatabaseSetup();
  const siteUrl = (process.env.SITE_URL ?? 'http://localhost:8080').replace(
    /\/$/,
    ''
  );

  const publicArticles = listForcedPublicArticles(50);

  const itemsXml = publicArticles
    .map((art) => {
      const canonicalUrl = `${siteUrl}/articles/${encodeURIComponent(art.slug)}`;
      const pubDate = new Date(art.published_at).toUTCString();
      const summary = art.excerpt || art.title;

      return `    <item>
      <title>${escapeXml(art.title)}</title>
      <link>${escapeXml(canonicalUrl)}</link>
      <guid isPermaLink="true">${escapeXml(canonicalUrl)}</guid>
      <pubDate>${escapeXml(pubDate)}</pubDate>
      <description>${escapeXml(summary)}</description>
    </item>`;
    })
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(report.siteNameAr)} | ${escapeXml(report.siteNameEn)}</title>
    <link>${escapeXml(siteUrl)}</link>
    <description>Personal Knowledge &amp; Writing Archive — Public Articles Feed</description>
    <language>ar</language>
    <atom:link href="${escapeXml(siteUrl)}/feed.xml" rel="self" type="application/rss+xml" />
${itemsXml}
  </channel>
</rss>`;

  return new NextResponse(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
}
