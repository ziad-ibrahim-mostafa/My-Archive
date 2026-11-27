import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';

type SanitizeSchema = typeof defaultSchema;
import rehypeSlug from 'rehype-slug';
import rehypeStringify from 'rehype-stringify';
import { toString as hastToString } from 'hast-util-to-string';
import { createHighlighter, type Highlighter } from 'shiki';
import { getReadDb } from '@/lib/db';

export interface TocItem {
  id: string;
  text: string;
  level: 2 | 3;
  dir: 'rtl' | 'ltr';
}

export interface RenderMarkdownOptions {
  unlistedToken?: string | null;
  copyLabel?: string;
  copiedLabel?: string;
}

export interface RenderedMarkdownResult {
  html: string;
  toc: TocItem[];
}

interface HastElement {
  type: 'element';
  tagName: string;
  properties: Record<string, unknown>;
  children: HastNode[];
}

interface HastText {
  type: 'text';
  value: string;
}

interface HastRoot {
  type: 'root';
  children: HastNode[];
}

type HastNode = HastElement | HastText | { type: string; children?: HastNode[]; value?: string; tagName?: string; properties?: Record<string, unknown> };

const ARABIC_STRONG_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const LATIN_STRONG_RE = /[A-Za-z]/;
const CANONICAL_MEDIA_RE = /^\.\/media\/([0-9A-Za-z_-]{6,64})\.([a-z0-9]{2,8})$/i;

/**
 * Detects the direction ('rtl' | 'ltr') from the first strong directional character in `text`.
 */
export function detectBlockDirection(
  text: string,
  fallback: 'rtl' | 'ltr' = 'rtl'
): 'rtl' | 'ltr' {
  for (const ch of text) {
    if (ARABIC_STRONG_RE.test(ch)) return 'rtl';
    if (LATIN_STRONG_RE.test(ch)) return 'ltr';
  }
  return fallback;
}

const SUPPORTED_SHIKI_LANGS = [
  'javascript',
  'typescript',
  'tsx',
  'jsx',
  'json',
  'sql',
  'bash',
  'shell',
  'html',
  'css',
  'markdown',
  'python',
  'go',
  'rust',
  'yaml',
  'dockerfile',
  'plaintext',
] as const;

const LANG_ALIASES: Record<string, string> = {
  js: 'javascript',
  ts: 'typescript',
  sh: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  md: 'markdown',
  py: 'python',
  rs: 'rust',
  text: 'plaintext',
  txt: 'plaintext',
};

let shikiPromise: Promise<Highlighter> | null = null;

async function getShikiHighlighter(): Promise<Highlighter> {
  if (!shikiPromise) {
    shikiPromise = createHighlighter({
      themes: ['github-light', 'github-dark-dimmed'],
      langs: [...SUPPORTED_SHIKI_LANGS],
    });
  }
  return shikiPromise;
}

const strictSanitizeSchema: SanitizeSchema = {
  ...defaultSchema,
  clobberPrefix: '',
  protocols: {
    ...defaultSchema.protocols,
    href: ['http', 'https', 'mailto'],
    src: ['http', 'https'],
  },
  attributes: {
    ...defaultSchema.attributes,
    code: [...(defaultSchema.attributes?.code ?? []), 'className'],
    input: [
      ...(defaultSchema.attributes?.input ?? []),
      'type',
      'checked',
      'disabled',
    ],
  },
};

function isElement(node: HastNode): node is HastElement {
  return node.type === 'element' && typeof node.tagName === 'string';
}

function lookupMediaDimensions(mediaId: string): {
  width: number | null;
  height: number | null;
  variants: number[];
  alt_text: string;
} | null {
  try {
    const { sqlite } = getReadDb();
    const row = sqlite
      .prepare(
        'SELECT width, height, variants, alt_text FROM media_assets WHERE id = ?'
      )
      .get(mediaId.toUpperCase()) as
      | {
          width: number | null;
          height: number | null;
          variants: string | null;
          alt_text: string;
        }
      | undefined;
    if (!row) return null;
    let parsedVariants: number[] = [];
    if (row.variants) {
      try {
        const arr = JSON.parse(row.variants);
        if (Array.isArray(arr)) {
          parsedVariants = arr.filter((n): n is number => typeof n === 'number');
        }
      } catch {
        parsedVariants = [];
      }
    }
    return {
      width: row.width,
      height: row.height,
      variants: parsedVariants,
      alt_text: row.alt_text,
    };
  } catch {
    return null;
  }
}

function resolveCanonicalMediaUrl(
  rawUrl: string,
  unlistedToken: string | null | undefined,
  isDownload: boolean
): string | null {
  const match = CANONICAL_MEDIA_RE.exec(rawUrl.trim());
  if (!match) return null;
  const mediaId = match[1]!;
  const basePath = unlistedToken
    ? `/u/${encodeURIComponent(unlistedToken)}/media/${encodeURIComponent(mediaId)}`
    : `/media/${encodeURIComponent(mediaId)}`;
  return isDownload ? `${basePath}?download=1` : basePath;
}

function isSafeLinkHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith('#') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./')
  ) {
    return !trimmed.startsWith('//');
  }
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'mailto:'
    );
  } catch {
    return false;
  }
}

/**
 * Renders canonical GFM Markdown into sanitized, bidi-annotated, Shiki-highlighted HTML
 * and extracts the Table of Contents (h2 & h3).
 */
export async function renderMarkdown(
  contentMd: string,
  options: RenderMarkdownOptions = {}
): Promise<RenderedMarkdownResult> {
  const toc: TocItem[] = [];
  const copyLabel = options.copyLabel ?? 'Copy';
  const highlighter = await getShikiHighlighter();
  const loadedLangs = new Set<string>(highlighter.getLoadedLanguages());

  function transformAstPlugin() {
    return (tree: HastRoot) => {
      function walkChildren(parent: { children: HastNode[] }, inPre = false) {
        const nextChildren: HastNode[] = [];

        for (const node of parent.children) {
          if (!isElement(node)) {
            nextChildren.push(node);
            continue;
          }

          node.properties = node.properties ?? {};

          // 1. Fenced Code Blocks (<pre><code>) -> Shiki dual-theme highlight + LTR wrapper
          if (node.tagName === 'pre') {
            const codeChild = node.children.find(
              (c): c is HastElement => isElement(c) && c.tagName === 'code'
            );
            const rawCode = hastToString(
              (codeChild ?? node) as Parameters<typeof hastToString>[0]
            ).replace(/\n$/, '');

            let lang = 'plaintext';
            const classNames = Array.isArray(codeChild?.properties?.className)
              ? (codeChild.properties.className as string[])
              : [];
            for (const cls of classNames) {
              if (typeof cls === 'string' && cls.startsWith('language-')) {
                const candidate = cls.slice('language-'.length).toLowerCase();
                const mapped = LANG_ALIASES[candidate] ?? candidate;
                if (loadedLangs.has(mapped)) {
                  lang = mapped;
                } else {
                  lang = 'plaintext';
                }
                break;
              }
            }

            const shikiHast = highlighter.codeToHast(rawCode, {
              lang,
              themes: {
                light: 'github-light',
                dark: 'github-dark-dimmed',
              },
              defaultColor: false,
            }) as unknown as HastRoot;

            const preElement = shikiHast.children.find(
              (c): c is HastElement => isElement(c) && c.tagName === 'pre'
            );

            if (preElement) {
              preElement.properties = {
                ...preElement.properties,
                dir: 'ltr',
                tabIndex: 0,
              };
            }

            const wrapper: HastElement = {
              type: 'element',
              tagName: 'div',
              properties: {
                className: ['code-block-wrapper'],
                dir: 'ltr',
              },
              children: [
                {
                  type: 'element',
                  tagName: 'div',
                  properties: {
                    className: ['code-block-header'],
                  },
                  children: [
                    {
                      type: 'element',
                      tagName: 'span',
                      properties: { className: ['code-block-lang'] },
                      children: [{ type: 'text', value: lang }],
                    },
                    {
                      type: 'element',
                      tagName: 'button',
                      properties: {
                        type: 'button',
                        className: ['code-copy-btn'],
                        'data-copy-code': '1',
                      },
                      children: [{ type: 'text', value: copyLabel }],
                    },
                  ],
                },
                preElement ?? node,
              ],
            };

            nextChildren.push(wrapper);
            continue;
          }

          // 2. Inline <code> inside prose -> bidi isolate LTR
          if (node.tagName === 'code' && !inPre) {
            node.properties.dir = 'ltr';
            const existingCls = Array.isArray(node.properties.className)
              ? (node.properties.className as string[])
              : [];
            node.properties.className = [...existingCls, 'bidi-isolate'];
            nextChildren.push(node);
            continue;
          }

          // 3. Images (<img>): Rewrite ./media/<id>.<ext> OR convert external images to safe links (Phase 4 §6)
          if (node.tagName === 'img') {
            const rawSrc = String(node.properties.src ?? '').trim();
            const altText = String(node.properties.alt ?? '').trim();
            const canonicalUrl = resolveCanonicalMediaUrl(
              rawSrc,
              options.unlistedToken,
              false
            );

            if (canonicalUrl) {
              const mediaMatch = CANONICAL_MEDIA_RE.exec(rawSrc);
              const mediaMeta = mediaMatch
                ? lookupMediaDimensions(mediaMatch[1]!)
                : null;
              const resolvedAlt =
                altText || (mediaMeta ? mediaMeta.alt_text : '');

              node.properties.src = canonicalUrl;
              node.properties.alt = resolvedAlt;
              node.properties.loading = 'lazy';
              node.properties.decoding = 'async';
              node.properties.className = ['editorial-image'];

              if (mediaMeta?.width && mediaMeta?.height) {
                node.properties.width = mediaMeta.width;
                node.properties.height = mediaMeta.height;
              }

              if (mediaMeta && mediaMeta.variants.length > 0) {
                const srcSetEntries = mediaMeta.variants.map(
                  (w) => `${canonicalUrl}?w=${w} ${w}w`
                );
                if (
                  mediaMeta.width &&
                  !mediaMeta.variants.includes(mediaMeta.width)
                ) {
                  srcSetEntries.push(`${canonicalUrl} ${mediaMeta.width}w`);
                }
                node.properties.srcSet = srcSetEntries.join(', ');
                node.properties.sizes = '(max-width: 768px) 100vw, 672px';
              }

              nextChildren.push(node);
              continue;
            }

            // External image -> render as link (never load external images)
            if (isSafeLinkHref(rawSrc)) {
              const linkNode: HastElement = {
                type: 'element',
                tagName: 'a',
                properties: {
                  href: rawSrc,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: ['external-image-link'],
                },
                children: [
                  {
                    type: 'text',
                    value: altText ? `🖼 ${altText}` : `🖼 ${rawSrc}`,
                  },
                ],
              };
              nextChildren.push(linkNode);
            }
            continue;
          }

          // 4. Links (<a>): Validate protocol, rewrite ./media/<id>.<ext> downloads, isolate URLs
          if (node.tagName === 'a') {
            const rawHref = String(node.properties.href ?? '').trim();
            const canonicalDownload = resolveCanonicalMediaUrl(
              rawHref,
              options.unlistedToken,
              true
            );

            if (canonicalDownload) {
              node.properties.href = canonicalDownload;
              node.properties.className = ['attachment-download-link'];
            } else if (!isSafeLinkHref(rawHref)) {
              delete node.properties.href;
            } else if (
              rawHref.startsWith('http://') ||
              rawHref.startsWith('https://')
            ) {
              node.properties.target = '_blank';
              node.properties.rel = 'noopener noreferrer';
            }

            walkChildren(node, inPre);
            nextChildren.push(node);
            continue;
          }

          // 5. Headings (h1-h6): Bidi detection, TOC extraction for h2 & h3, and heading anchor
          if (/^h[1-6]$/.test(node.tagName)) {
            const headingText = hastToString(
              node as Parameters<typeof hastToString>[0]
            ).trim();
            const dir = detectBlockDirection(headingText);
            node.properties.dir = dir;
            node.properties.lang = dir === 'rtl' ? 'ar' : 'en';

            const id = String(node.properties.id ?? '').trim();
            if (
              id &&
              headingText &&
              (node.tagName === 'h2' || node.tagName === 'h3')
            ) {
              toc.push({
                id,
                text: headingText,
                level: node.tagName === 'h2' ? 2 : 3,
                dir,
              });
            }

            walkChildren(node, inPre);

            if (id) {
              node.children.push({
                type: 'element',
                tagName: 'a',
                properties: {
                  href: `#${id}`,
                  className: ['heading-anchor'],
                  'aria-hidden': 'true',
                  tabIndex: -1,
                },
                children: [{ type: 'text', value: ' #' }],
              });
            }

            nextChildren.push(node);
            continue;
          }

          // 6. Block elements (p, li, blockquote, td, th): Set block-level dir and lang
          if (
            node.tagName === 'p' ||
            node.tagName === 'li' ||
            node.tagName === 'blockquote' ||
            node.tagName === 'td' ||
            node.tagName === 'th'
          ) {
            const blockText = hastToString(
              node as Parameters<typeof hastToString>[0]
            ).trim();
            if (blockText) {
              const dir = detectBlockDirection(blockText);
              node.properties.dir = dir;
            } else {
              node.properties.dir = 'auto';
            }
            walkChildren(node, inPre);
            nextChildren.push(node);
            continue;
          }

          // 7. Tables (<table>): Wrap in horizontally scrollable accessible region
          if (node.tagName === 'table') {
            walkChildren(node, inPre);
            const tableWrapper: HastElement = {
              type: 'element',
              tagName: 'div',
              properties: {
                className: ['table-scroll-wrapper'],
                tabIndex: 0,
                role: 'region',
                'aria-label': 'Table',
              },
              children: [node],
            };
            nextChildren.push(tableWrapper);
            continue;
          }

          walkChildren(node, inPre);
          nextChildren.push(node);
        }

        parent.children = nextChildren;
      }

      walkChildren(tree, false);
    };
  }

  const file = await unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype, { allowDangerousHtml: false })
    .use(rehypeSanitize, strictSanitizeSchema)
    .use(rehypeSlug)
    .use(transformAstPlugin)
    .use(rehypeStringify)
    .process(contentMd);

  return {
    html: String(file),
    toc,
  };
}
