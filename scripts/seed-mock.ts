/**
 * Mock-data seeder (additive, reversible).
 *
 *   npx.cmd tsx scripts/seed-mock.ts            -> add ~48 demo articles
 *   npx.cmd tsx scripts/seed-mock.ts --remove   -> remove ONLY demo content
 *
 * Every demo article carries the tag `mock-demo`; demo categories use the
 * `demo-` slug prefix. Real content is never modified or deleted.
 * Target DB: DATABASE_PATH (defaults to ./data/db/archive.db).
 */
import { getWriteDb, runMigrations, closeDatabases } from '../src/lib/db';
import { createSession, resolveSessionToken } from '../src/lib/auth/session';
import {
  createArticle,
  createCategory,
  publishArticle,
  trashArticle,
  permanentlyDeleteArticle,
  getAdminArticleById,
} from '../src/lib/services/articles';

process.env.DATABASE_PATH ??= './data/db/archive.db';
const MARK = 'mock-demo';
const ORIGIN = 'http://localhost:8080';

const CATS = [
  { slug: 'demo-frontend', ar: 'ØªØ·ÙˆÙŠØ± Ø§Ù„ÙˆØ§Ø¬Ù‡Ø§Øª', en: 'Front-End' },
  { slug: 'demo-databases', ar: 'Ù‚ÙˆØ§Ø¹Ø¯ Ø§Ù„Ø¨ÙŠØ§Ù†Ø§Øª', en: 'Databases' },
  { slug: 'demo-design', ar: 'Ø§Ù„ØªØµÙ…ÙŠÙ… ÙˆØªØ¬Ø±Ø¨Ø© Ø§Ù„Ù…Ø³ØªØ®Ø¯Ù…', en: 'Design & UX' },
  { slug: 'demo-career', ar: 'Ø§Ù„Ù…Ø³Ø§Ø± Ø§Ù„Ù…Ù‡Ù†ÙŠ', en: 'Career' },
  { slug: 'demo-notes', ar: 'Ù…Ù„Ø§Ø­Ø¸Ø§Øª ÙˆÙ…Ù‚Ø§Ù„Ø§Øª Ù‚ØµÙŠØ±Ø©', en: 'Notes' },
  { slug: 'demo-security', ar: 'Ø§Ù„Ø£Ù…Ø§Ù† ÙˆØ§Ù„Ø®ØµÙˆØµÙŠØ©', en: 'Security' },
];

const AR_TOPICS = [
  'Ù…Ø¯Ø®Ù„ Ø¥Ù„Ù‰ React Server Components',
  'ÙƒÙŠÙ ØªØ¹Ù…Ù„ ÙÙ‡Ø§Ø±Ø³ SQLite Ø§Ù„ÙƒØ§Ù…Ù„Ø© Ø§Ù„Ù†Øµ FTS5',
  'ØªØµÙ…ÙŠÙ… Ù†Ø¸Ø§Ù… Ø£Ù„ÙˆØ§Ù† Ø¯Ø§ÙƒÙ† Ù…Ø±ÙŠØ­ Ù„Ù„Ø¹ÙŠÙ†',
  'Ø®Ø·ÙˆØ§Øª Ø£ÙˆÙ„ Ø³Ù†Ø© ÙƒÙ…Ø·ÙˆØ± ÙˆØ§Ø¬Ù‡Ø§Øª',
  'Ø­Ù…Ø§ÙŠØ© ØªØ·Ø¨ÙŠÙ‚Ùƒ Ø¨Ø§Ø³ØªØ®Ø¯Ø§Ù… WebAuthn',
  'ØªØ­Ø³ÙŠÙ† Ø£Ø¯Ø§Ø¡ Ø§Ù„ØµÙØ­Ø§Øª Ø¨Ø§Ø³ØªØ®Ø¯Ø§Ù… Ø§Ù„ØªØ­Ù…ÙŠÙ„ Ø§Ù„ÙƒØ³ÙˆÙ„',
  'Ø§Ù„ÙØ±Ù‚ Ø¨ÙŠÙ† Flexbox Ùˆ Grid Ø¨Ø£Ù…Ø«Ù„Ø© Ø¹Ù…Ù„ÙŠØ©',
  'ÙƒØªØ§Ø¨Ø© Ø§Ø®ØªØ¨Ø§Ø±Ø§Øª ÙˆØ­Ø¯Ø© ÙØ¹Ù‘Ø§Ù„Ø© Ø¨Ø§Ø³ØªØ®Ø¯Ø§Ù… Vitest',
  'Ø¥Ø¯Ø§Ø±Ø© Ø§Ù„Ø­Ø§Ù„Ø© ÙÙŠ ØªØ·Ø¨ÙŠÙ‚Ø§Øª Next.js Ø§Ù„ÙƒØ¨ÙŠØ±Ø©',
  'Ø£Ø³Ø§Ø³ÙŠØ§Øª Ø§Ù„ÙˆØµÙˆÙ„ÙŠØ© ÙÙŠ ØªØµÙ…ÙŠÙ… Ø§Ù„ÙˆØ§Ø¬Ù‡Ø§Øª Ø§Ù„Ø¹Ø±Ø¨ÙŠØ©',
  'Ù„Ù…Ø§Ø°Ø§ Ø£Ø­Ø¨ Ø§Ù„Ø®ØµØ§Ø¦Øµ Ø§Ù„Ù…Ù†Ø·Ù‚ÙŠØ© ÙÙŠ CSS',
  'Ù†ØµØ§Ø¦Ø­ Ù„Ù„ØªØ­Ø¶ÙŠØ± Ù„Ù…Ù‚Ø§Ø¨Ù„Ø© Ø¹Ù…Ù„ ØªÙ‚Ù†ÙŠØ©',
  'ØªÙ†Ø¸ÙŠÙ… Ù…Ù„Ø§Ø­Ø¸Ø§ØªÙƒ Ø§Ù„Ø´Ø®ØµÙŠØ© Ø¨Ø·Ø±ÙŠÙ‚Ø© Zettelkasten',
  'Ø¯Ù„ÙŠÙ„ Ø¹Ù…Ù„ÙŠ Ù„Ù€ TypeScript Ø§Ù„ØµØ§Ø±Ù…',
  'ØªØ±Ø­ÙŠÙ„ Ù‚Ø§Ø¹Ø¯Ø© Ø¨ÙŠØ§Ù†Ø§Øª Ø¨Ø¯ÙˆÙ† ØªÙˆÙ‚Ù Ø§Ù„Ø®Ø¯Ù…Ø©',
  'ÙƒÙŠÙ ØªÙƒØªØ¨ Ø±Ø³Ø§Ø¦Ù„ commit Ù…ÙÙ‡ÙˆÙ…Ø©',
  'Ø®Ø·ÙˆØ· Ø§Ù„ÙˆÙŠØ¨ Ø§Ù„Ø¹Ø±Ø¨ÙŠØ©: Ø§Ù„Ù†Ø³Ø® Ù…Ù‚Ø§Ø¨Ù„ Ø§Ù„ÙƒÙˆÙÙŠ',
  'Ù‚Ø±Ø§Ø¡Ø© Ø³Ø±ÙŠØ¹Ø© ÙÙŠ ØªØ§Ø±ÙŠØ® Ø§Ù„Ø¥Ù†ØªØ±Ù†Øª Ø§Ù„Ø¹Ø±Ø¨ÙŠ',
  'Ø§Ù„ØªØ¹Ø§Ù…Ù„ Ù…Ø¹ Ø§Ù„Ø§ØªØ¬Ø§Ù‡ Ù…Ù† Ø§Ù„ÙŠÙ…ÙŠÙ† Ù„Ù„ÙŠØ³Ø§Ø± ÙÙŠ CodeMirror',
  'Ø§Ù„Ù†Ø³Ø® Ø§Ù„Ø§Ø­ØªÙŠØ§Ø·ÙŠ Ø§Ù„Ø¢Ù…Ù† Ù„Ù‚Ø§Ø¹Ø¯Ø© SQLite',
  'Ø£Ø®Ø·Ø§Ø¡ Ø´Ø§Ø¦Ø¹Ø© ÙÙŠ ÙƒØªØ§Ø¨Ø© CSS',
  'Ù…Ù‚Ø¯Ù…Ø© ÙÙŠ ØªØ­Ù„ÙŠÙ„ Ø£Ø¯Ø§Ø¡ Ø§Ù„ÙˆÙŠØ¨',
  'ÙƒÙŠÙ ØªÙ‚Ø±Ø£ ÙƒÙˆØ¯ Ù…Ø´Ø±ÙˆØ¹ Ø¶Ø®Ù… Ù„Ø£ÙˆÙ„ Ù…Ø±Ø©',
  'ÙƒÙ„Ù…Ø§Øª Ø§Ù„Ù…Ø±ÙˆØ± Ù…Ù‚Ø§Ø¨Ù„ Ù…ÙØ§ØªÙŠØ­ Ø§Ù„Ù…Ø±ÙˆØ±',
];
const EN_TOPICS = [
  'A Practical Guide to Tailwind CSS v4',
  'Understanding SQLite WAL Mode',
  'Designing Dark Mode That Actually Works',
  'Notes on Learning in Public',
  'Building Accessible Forms in React',
  'Web Performance Budgets Explained',
  'Why I Self-Host My Writing',
  'Drizzle ORM Migrations in Practice',
  'Bidirectional Text: Pitfalls and Fixes',
  'Next.js Caching Without the Confusion',
  'Writing Documentation People Read',
  'A Short History of Passkeys',
  'Refactoring Legacy JavaScript Safely',
  'Typography Basics for Developers',
  'Backups You Can Actually Restore',
  'Reading Source Code Effectively',
  'Git Habits That Save Hours',
  'Threat Modeling for Personal Projects',
  'Debounce vs Throttle with Examples',
  'Career Lessons from Five Years of Front-End',
  'Keyboard Navigation Done Right',
  'Content Security Policy Quick Start',
  'Markdown Tips for Technical Writers',
  'Image Optimization Pipelines with Sharp',
];
const TAGS = [
  'react', 'nextjs', 'css', 'typescript', 'sqlite', 'ux', 'a11y',
  'performance', 'testing', 'rtl', 'security', 'career', 'notes', 'tools',
];

const rnd = (seed: number) => {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
};

function bodyAr(title: string, i: number): string {
  return `## Ù…Ù‚Ø¯Ù…Ø©

Ù‡Ø°Ù‡ Ù…Ù‚Ø§Ù„Ø© ØªØ¬Ø±ÙŠØ¨ÙŠØ© Ø¨Ø¹Ù†ÙˆØ§Ù† **${title}** Ù„Ø§Ø®ØªØ¨Ø§Ø± Ø¹Ø±Ø¶ Ø§Ù„Ù…Ø­ØªÙˆÙ‰ Ø§Ù„Ø¹Ø±Ø¨ÙŠ Ù…Ù† Ø§Ù„ÙŠÙ…ÙŠÙ† Ø¥Ù„Ù‰ Ø§Ù„ÙŠØ³Ø§Ø±ØŒ ÙˆØ§Ù„ØªÙØ§Ù Ø§Ù„Ø£Ø³Ø·Ø± Ø§Ù„Ø·ÙˆÙŠÙ„Ø©ØŒ ÙˆØ§Ù„Ø®Ù„Ø· Ù…Ø¹ ÙƒÙ„Ù…Ø§Øª Ù„Ø§ØªÙŠÙ†ÙŠØ© Ù…Ø«Ù„ \`useEffect\` Ùˆ Next.js Ùˆ SQLite.

## Ø§Ù„Ù†Ù‚Ø§Ø· Ø§Ù„Ø±Ø¦ÙŠØ³ÙŠØ©

- Ø§Ù„Ù†Ù‚Ø·Ø© Ø§Ù„Ø£ÙˆÙ„Ù‰: Ø§Ù„Ø§ØªØ¬Ø§Ù‡ Ø§Ù„ØµØ­ÙŠØ­ Ù„Ù„Ù†Øµ Ø§Ù„Ø¹Ø±Ø¨ÙŠ ${i}.
- Ø§Ù„Ù†Ù‚Ø·Ø© Ø§Ù„Ø«Ø§Ù†ÙŠØ©: Ø§Ù„Ø£Ø±Ù‚Ø§Ù… Ø§Ù„ØºØ±Ø¨ÙŠØ© 0123456789 ÙÙŠ ÙƒÙ„ Ù…ÙƒØ§Ù†.
- Ø§Ù„Ù†Ù‚Ø·Ø© Ø§Ù„Ø«Ø§Ù„Ø«Ø©: [Ø±Ø§Ø¨Ø· ØªØ¬Ø±ÙŠØ¨ÙŠ](https://example.com/${i}).

> Ø§Ù‚ØªØ¨Ø§Ø³ ØªØ¬Ø±ÙŠØ¨ÙŠ ÙŠÙˆØ¶Ø­ ÙƒÙŠÙ ÙŠØ¸Ù‡Ø± Ø§Ù„Ø§Ù‚ØªØ¨Ø§Ø³ Ø¯Ø§Ø®Ù„ Ø§Ù„Ù…Ù‚Ø§Ù„ Ø§Ù„Ø¹Ø±Ø¨ÙŠ Ø¨Ø´ÙƒÙ„ Ù…Ø±ÙŠØ­ Ù„Ù„Ù‚Ø±Ø§Ø¡Ø©.

### Ù…Ø«Ø§Ù„ Ø¨Ø±Ù…Ø¬ÙŠ

\`\`\`ts
export function sum(a: number, b: number): number {
  return a + b; // LTR Ø¯Ø§Ø®Ù„ Ù…Ù‚Ø§Ù„ RTL
}
\`\`\`

## Ø¬Ø¯ÙˆÙ„ Ù…Ù‚Ø§Ø±Ù†Ø©

| Ø§Ù„Ù…ÙŠØ²Ø© | Ø§Ù„ÙˆØµÙ | Ø§Ù„ØªÙ‚ÙŠÙŠÙ… |
| --- | --- | --- |
| Ø§Ù„Ø³Ø±Ø¹Ø© | Ø§Ø³ØªØ¬Ø§Ø¨Ø© ÙÙˆØ±ÙŠØ© | ${(i % 5) + 1}/5 |
| Ø§Ù„Ø¨Ø³Ø§Ø·Ø© | Ø³Ù‡Ù„ Ø§Ù„ØµÙŠØ§Ù†Ø© | ${((i + 2) % 5) + 1}/5 |

## Ù‚Ø§Ø¦Ù…Ø© Ù…Ù‡Ø§Ù…

- [x] ÙƒØªØ§Ø¨Ø© Ø§Ù„Ù…Ø³ÙˆØ¯Ø©
- [x] Ù…Ø±Ø§Ø¬Ø¹Ø© Ø§Ù„Ù„ØºØ©
- [ ] Ø¥Ø¶Ø§ÙØ© ØµÙˆØ± ØªÙˆØ¶ÙŠØ­ÙŠØ©

${'ÙˆÙ‡Ø°Ù‡ ÙÙ‚Ø±Ø© Ø¥Ø¶Ø§ÙÙŠØ© Ø·ÙˆÙŠÙ„Ø© Ù†Ø³Ø¨ÙŠØ§ Ù„Ø§Ø®ØªØ¨Ø§Ø± Ø·ÙˆÙ„ Ø§Ù„Ù…Ù‚Ø§Ù„ ÙˆØ²Ù…Ù† Ø§Ù„Ù‚Ø±Ø§Ø¡Ø© ÙˆØªÙ‚Ø³ÙŠÙ… Ø§Ù„ØµÙØ­Ø§Øª Ø¹Ù†Ø¯ Ø§Ù„Ø·Ø¨Ø§Ø¹Ø©. '.repeat(
    6 + (i % 8)
  )}

## Ø§Ù„Ø®Ù„Ø§ØµØ©

Ø´ÙƒØ±Ø§ Ù„Ù‚Ø±Ø§Ø¡ØªÙƒ. Ù‡Ø°Ù‡ Ø§Ù„Ù…Ù‚Ø§Ù„Ø© Ø¬Ø²Ø¡ Ù…Ù† Ø¨ÙŠØ§Ù†Ø§Øª ØªØ¬Ø±ÙŠØ¨ÙŠØ© ÙˆÙŠÙ…ÙƒÙ† Ø­Ø°ÙÙ‡Ø§ Ø¨Ø£Ù…Ø§Ù†.`;
}

function bodyEn(title: string, i: number): string {
  return `## Introduction

This is a demo article titled **${title}** used to test English LTR rendering, long-line wrapping, and mixed content such as \`useState\`, Next.js and SQLite.

## Key Points

- Point one: correct left-to-right flow ${i}.
- Point two: Western numerals 0123456789.
- Point three: [sample link](https://example.com/${i}).

> A sample blockquote to check how quotes read inside English articles.

### Code Sample

\`\`\`ts
export const double = (n: number) => n * 2;
\`\`\`

## Comparison

| Feature | Notes | Score |
| --- | --- | --- |
| Speed | Fast enough | ${(i % 5) + 1}/5 |
| Simplicity | Easy to maintain | ${((i + 2) % 5) + 1}/5 |

## Checklist

- [x] Draft
- [x] Proofread
- [ ] Add diagrams

${'Here is another fairly long paragraph to exercise reading time, wrapping and print layout for the article reader. '.repeat(
    6 + (i % 8)
  )}

## Summary

Thanks for reading. This article is demo data and is safe to delete.`;
}

function getAdminCtx(origin: string) {
  const { sqlite } = getWriteDb();
  const row = sqlite
    .prepare(
      `SELECT id FROM authenticators WHERE role='admin_device' AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`
    )
    .get() as { id: string } | undefined;
  if (!row) throw new Error('No active admin device found. Enroll first.');
  const s = createSession({
    role: 'admin',
    authenticatorId: row.id,
    origin,
    withInitialStepUp: true,
    now: Date.now(),
  });
  return { ctx: resolveSessionToken(s.rawToken, origin, Date.now())!, rawToken: s.rawToken };
}

function seed() {
  const { sqlite } = getWriteDb();
  const { ctx, rawToken } = getAdminCtx(ORIGIN);
  try {
    const existing = sqlite
      .prepare(`SELECT COUNT(*) c FROM tags WHERE slug = ?`)
      .get(MARK) as { c: number };
    if (existing.c > 0) {
      console.log('Mock data already present. Run with --remove first.');
      return;
    }

    const catIds: string[] = [];
    for (const [idx, c] of CATS.entries()) {
      const found = sqlite
        .prepare('SELECT id FROM categories WHERE slug = ?')
        .get(c.slug) as { id: string } | undefined;
      catIds.push(
        found?.id ??
          createCategory(ctx, {
            nameAr: c.ar,
            nameEn: c.en,
            slug: c.slug,
            sortOrder: 100 + idx,
          }).id
      );
    }

    const r = rnd(42);
    const now = Date.now();
    const DAY = 86_400_000;
    let n = 0;
    const stats = { public: 0, unlisted: 0, private: 0, draft: 0, featured: 0 };

    const all = [
      ...AR_TOPICS.map((t) => ({ t, lang: 'ar' as const })),
      ...EN_TOPICS.map((t) => ({ t, lang: 'en' as const })),
    ];
    for (const { t, lang } of all) {
      n++;
      const roll = r();
      const kind =
        roll < 0.65 ? 'public' : roll < 0.78 ? 'unlisted' : roll < 0.88 ? 'private' : 'draft';
      const tagCount = 1 + Math.floor(r() * 3);
      const tags = [MARK];
      for (let k = 0; k < tagCount; k++) tags.push(TAGS[Math.floor(r() * TAGS.length)]!);
      const featured = kind === 'public' && r() < 0.18;
      const publishedAt = now - Math.floor(r() * 700) * DAY - Math.floor(r() * DAY);

      const art = createArticle(ctx, {
        title: t,
        excerpt:
          lang === 'ar'
            ? `Ù…Ù„Ø®Øµ ØªØ¬Ø±ÙŠØ¨ÙŠ Ù„Ù„Ù…Ù‚Ø§Ù„ Ø±Ù‚Ù… ${n}: ${t}.`
            : `Demo summary for article ${n}: ${t}.`,
        contentMd: lang === 'ar' ? bodyAr(t, n) : bodyEn(t, n),
        lang,
        dir: 'auto',
        categoryId: catIds[Math.floor(r() * catIds.length)],
        tags: Array.from(new Set(tags)),
        visibility: kind === 'draft' ? 'public' : kind,
        isFeatured: featured,
        publishedAt: kind === 'draft' ? null : publishedAt,
      });
      if (kind !== 'draft') {
        publishArticle(ctx, art.id, { expectedVersion: art.version });
      }
      stats[kind]++;
      if (featured) stats.featured++;
    }
    console.log(`Seeded ${n} demo articles`, stats);
  } finally {
    sqlite.prepare('DELETE FROM sessions WHERE 1=0').run();
    // Remove the temporary seeding session only.
    const { createHash } = require('node:crypto');
    const hash = createHash('sha256').update(rawToken).digest('hex');
    for (const col of ['token_hash', 'id']) {
      try {
        sqlite.prepare(`DELETE FROM sessions WHERE ${col} = ?`).run(hash);
      } catch {
        /* column not present */
      }
    }
  }
}

function remove() {
  const { sqlite } = getWriteDb();
  const { ctx, rawToken } = getAdminCtx(ORIGIN);
  const ids = sqlite
    .prepare(
      `SELECT a.id FROM articles a
       JOIN article_tags at ON at.article_id = a.id
       JOIN tags t ON t.id = at.tag_id
       WHERE t.slug = ?`
    )
    .all(MARK) as { id: string }[];
  for (const { id } of ids) {
    const a = getAdminArticleById(ctx, id);
    if (a && a.deleted_at === null) trashArticle(ctx, id);
    permanentlyDeleteArticle(ctx, id);
  }
  sqlite.prepare(`DELETE FROM tags WHERE slug = ?`).run(MARK);
  sqlite
    .prepare(
      `DELETE FROM categories WHERE slug LIKE 'demo-%'
       AND id NOT IN (SELECT category_id FROM articles WHERE category_id IS NOT NULL)`
    )
    .run();
  console.log(`Removed ${ids.length} demo articles.`);
  void rawToken;
}

runMigrations();
if (process.argv.includes('--remove')) remove();
else seed();
closeDatabases();
