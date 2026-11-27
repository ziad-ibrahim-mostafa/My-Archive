import type { MetadataRoute } from 'next';
import { runMigrations } from '@/lib/db';
import type { ViewerContext } from '@/lib/auth/session';
import { listVisibleCategories } from '@/lib/search/query';
import { listForcedPublicArticles } from '@/lib/services/reading';

export const dynamic = 'force-dynamic';

export default function sitemap(): MetadataRoute.Sitemap {
  runMigrations();
  const siteUrl = (process.env.SITE_URL ?? 'http://localhost:8080').replace(
    /\/$/,
    ''
  );
  const anonCtx: ViewerContext = {
    role: 'anonymous',
    isStepUpFresh: false,
    origin: siteUrl,
  };
  const publicArticles = listForcedPublicArticles(2000);
  const publicCategories = listVisibleCategories(anonCtx);

  const entries: MetadataRoute.Sitemap = [
    {
      url: `${siteUrl}/`,
      lastModified: new Date(),
      changeFrequency: 'daily',
      priority: 1.0,
    },
    {
      url: `${siteUrl}/articles`,
      lastModified: new Date(),
      changeFrequency: 'daily',
      priority: 0.8,
    },
    {
      url: `${siteUrl}/categories`,
      lastModified: new Date(),
      changeFrequency: 'weekly',
      priority: 0.6,
    },
  ];

  for (const cat of publicCategories) {
    entries.push({
      url: `${siteUrl}/categories/${cat.slug}`,
      lastModified: new Date(),
      changeFrequency: 'weekly',
      priority: 0.6,
    });
  }

  for (const art of publicArticles) {
    entries.push({
      url: `${siteUrl}/articles/${art.slug}`,
      lastModified: new Date(art.content_updated_at),
      changeFrequency: 'monthly',
      priority: 0.7,
    });
  }

  return entries;
}
