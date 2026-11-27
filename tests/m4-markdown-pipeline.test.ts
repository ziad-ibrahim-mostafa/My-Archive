import { describe, it, expect } from 'vitest';
import { renderMarkdown } from '../src/lib/markdown/render';

describe('M4: Markdown Rendering, XSS Sanitization, Shiki, Bidi & TOC Pipeline', () => {
  it('disables raw HTML and strips XSS payloads and unsafe link protocols', async () => {
    const md = `
# Security Test

<script>alert("xss")</script>
<img src="x" onerror="alert(1)" />
<iframe src="https://evil.example.com"></iframe>

[Malicious Link](javascript:alert(1))
[Data Link](data:text/html,<script>alert(1)</script>)
[Safe External](https://example.com/docs)
`;

    const { html } = await renderMarkdown(md);

    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror=');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).toContain(
      'href="https://example.com/docs" target="_blank" rel="noopener noreferrer"'
    );
  });

  it('converts external images to safe external links and rewrites canonical ./media/<id>.<ext> paths for standard and unlisted contexts', async () => {
    const md = `
![Remote Diagram](https://thirdparty.example.com/track.png)

![Local Diagram](./media/01J87TMQX7WWNCSS7SXWP4G095.webp)

[Download Benchmark PDF](./media/01J87TMQX7WWNCSS7SXWP4G096.pdf)
`;

    // 1. Standard context
    const std = await renderMarkdown(md);
    expect(std.html).not.toContain(
      '<img src="https://thirdparty.example.com/track.png"'
    );
    expect(std.html).toContain(
      '<a href="https://thirdparty.example.com/track.png" target="_blank" rel="noopener noreferrer" class="external-image-link">🖼 Remote Diagram</a>'
    );
    expect(std.html).toContain(
      'src="/media/01J87TMQX7WWNCSS7SXWP4G095"'
    );
    expect(std.html).toContain(
      'href="/media/01J87TMQX7WWNCSS7SXWP4G096?download=1" class="attachment-download-link"'
    );

    // 2. Unlisted token context
    const unlisted = await renderMarkdown(md, {
      unlistedToken: 'secret_tok_999',
    });
    expect(unlisted.html).toContain(
      'src="/u/secret_tok_999/media/01J87TMQX7SXWP4G095"'.replace(
        '01J87TMQX7SXWP4G095',
        '01J87TMQX7WWNCSS7SXWP4G095'
      )
    );
    expect(unlisted.html).toContain(
      'href="/u/secret_tok_999/media/01J87TMQX7WWNCSS7SXWP4G096?download=1"'
    );
  });

  it('annotates block direction (rtl/ltr), isolates inline code, wraps GFM tables, and highlights code blocks with Shiki dual themes', async () => {
    const md = `
## لماذا اخترتُ SQLite؟

عندما نستخدم \`useEffect\` أو \`better-sqlite3\` داخل فقرة عربية، يبقى الكود معزولًا باتجاه LTR.

### Architecture Overview

This English paragraph automatically receives \`dir="ltr"\`.

\`\`\`ts
const db = new Database('archive.db');
db.pragma('journal_mode = WAL');
\`\`\`

| Feature | Status |
| --- | --- |
| FTS5 | Active |
`;

    const { html, toc } = await renderMarkdown(md, { copyLabel: 'نسخ' });

    // 1. TOC extracted for h2 (Arabic RTL) and h3 (English LTR)
    expect(toc).toHaveLength(2);
    expect(toc[0]).toMatchObject({
      text: 'لماذا اخترتُ SQLite؟',
      level: 2,
      dir: 'rtl',
    });
    expect(toc[1]).toMatchObject({
      text: 'Architecture Overview',
      level: 3,
      dir: 'ltr',
    });

    // 2. Block-level dir and inline code bidi-isolate
    expect(html).toContain('<p dir="rtl">');
    expect(html).toContain('<p dir="ltr">');
    expect(html).toContain('<code dir="ltr" class="bidi-isolate">useEffect</code>');

    // 3. Shiki dual-theme code block with copy button
    expect(html).toContain('<div class="code-block-wrapper" dir="ltr">');
    expect(html).toContain('<span class="code-block-lang">typescript</span>');
    expect(html).toContain(
      '<button type="button" class="code-copy-btn" data-copy-code="1">نسخ</button>'
    );
    expect(html).toContain('--shiki-light:');
    expect(html).toContain('--shiki-dark:');

    // 4. Table scroll wrapper
    expect(html).toContain(
      '<div class="table-scroll-wrapper" tabindex="0" role="region" aria-label="Table">'
    );
  });
});
