import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const siteUrl = (process.env.SITE_URL ?? 'http://localhost:8080').replace(
    /\/$/,
    ''
  );

  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/articles', '/categories', '/tags'],
        disallow: [
          '/admin',
          '/auth',
          '/u/',
          '/favorites',
          '/api/',
          '/spike/',
        ],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
