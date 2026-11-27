'use client';

import React, { useEffect, useRef, useState } from 'react';
import { EditorState, RangeSetBuilder } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  keymap,
  placeholder as cmPlaceholder,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentMore,
  indentLess,
  indentWithTab,
  redo,
  undo,
} from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import {
  HighlightStyle,
  syntaxHighlighting,
} from '@codemirror/language';
import { tags as lezerTags } from '@lezer/highlight';
import { useTranslations } from 'next-intl';

const editorialHighlightStyle = HighlightStyle.define([
  {
    tag: [lezerTags.heading1, lezerTags.heading2, lezerTags.heading3],
    fontWeight: '600',
  },
  {
    tag: lezerTags.strong,
    fontWeight: '600',
  },
  {
    tag: lezerTags.emphasis,
    fontStyle: 'italic',
  },
  {
    tag: [
      lezerTags.processingInstruction,
      lezerTags.meta,
      lezerTags.punctuation,
      lezerTags.url,
    ],
    color: 'var(--text-muted)',
  },
  {
    tag: lezerTags.monospace,
    fontFamily: 'var(--font-plex-mono), monospace',
  },
]);

const fencedCodeLineDeco = Decoration.line({
  attributes: {
    class: 'cm-fenced-code-line',
    dir: 'ltr',
  },
});

/**
 * Decorates lines inside ```...``` fenced code blocks with `dir="ltr"`
 * so code syntax (semicolons, brackets, backticks) never flips in RTL mode,
 * while Arabic prose and headings flow from right to left.
 */
const fencedCodeBlockDirPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = this.buildDeco(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = this.buildDeco(update.view);
      }
    }

    buildDeco(view: EditorView): DecorationSet {
      const builder = new RangeSetBuilder<Decoration>();
      const doc = view.state.doc;
      let inFence = false;

      for (let i = 1; i <= doc.lines; i++) {
        const line = doc.line(i);
        const trimmed = line.text.trimStart();
        if (trimmed.startsWith('```')) {
          builder.add(line.from, line.from, fencedCodeLineDeco);
          inFence = !inFence;
        } else if (inFence) {
          builder.add(line.from, line.from, fencedCodeLineDeco);
        }
      }
      return builder.finish();
    }
  },
  {
    decorations: (v) => v.decorations,
  }
);

export interface UploadedMediaInfo {
  id: string;
  storage_key: string;
  kind: 'image' | 'file';
  mime_type: string;
  original_filename: string;
  size_bytes: number;
}

export interface MarkdownCodeMirrorProps {
  value: string;
  onChange: (nextValue: string) => void;
  onSaveShortcut?: () => void;
  onPublishShortcut?: () => void;
  onCycleViewModeShortcut?: () => void;
  onAttachmentUploaded?: (asset: UploadedMediaInfo) => void;
  onDirChange?: (nextDir: 'rtl' | 'ltr') => void;
  initialDir?: 'auto' | 'rtl' | 'ltr';
  placeholder?: string;
  minHeight?: string;
  hideToolbar?: boolean;
}

type LineBlockStyle = 'normal' | 'h1' | 'h2' | 'h3' | 'quote';
type EditorFontChoice = 'naskh' | 'sans' | 'mono';

export function MarkdownCodeMirror({
  value,
  onChange,
  onSaveShortcut,
  onPublishShortcut,
  onCycleViewModeShortcut,
  onAttachmentUploaded,
  onDirChange,
  initialDir,
  placeholder,
  minHeight = '75vh',
  hideToolbar = false,
}: MarkdownCodeMirrorProps) {
  const t = useTranslations('editor');
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSaveShortcut);
  const onPublishRef = useRef(onPublishShortcut);
  const onCycleRef = useRef(onCycleViewModeShortcut);

  // Google Docs toolbar states
  const [blockStyle, setBlockStyle] = useState<LineBlockStyle>('normal');
  const [fontChoice, setFontChoice] = useState<EditorFontChoice>('naskh');
  const [fontSizePx, setFontSizePx] = useState<number>(19);
  const [editorDir, setEditorDir] = useState<'rtl' | 'ltr'>('rtl');

  const [pendingImageFile, setPendingImageFile] = useState<File | null>(null);
  const [pendingAltText, setPendingAltText] = useState('');
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  onChangeRef.current = onChange;
  onSaveRef.current = onSaveShortcut;
  onPublishRef.current = onPublishShortcut;
  onCycleRef.current = onCycleViewModeShortcut;

  const resolvedPlaceholder = placeholder ?? t('editorPlaceholder');

  function detectCurrentLineStyle(view: EditorView): LineBlockStyle {
    const { from } = view.state.selection.main;
    const lineText = view.state.doc.lineAt(from).text;
    if (lineText.startsWith('# ')) return 'h1';
    if (lineText.startsWith('## ')) return 'h2';
    if (lineText.startsWith('### ')) return 'h3';
    if (lineText.startsWith('> ')) return 'quote';
    return 'normal';
  }

  function wrapSelection(
    view: EditorView,
    prefix: string,
    suffix: string,
    defaultText: string
  ): boolean {
    const { from, to } = view.state.selection.main;
    const selected = view.state.sliceDoc(from, to) || defaultText;
    const replacement = `${prefix}${selected}${suffix}`;
    view.dispatch({
      changes: { from, to, insert: replacement },
      selection: {
        anchor: from + prefix.length,
        head: from + prefix.length + selected.length,
      },
    });
    view.focus();
    return true;
  }

  function prefixCurrentLine(view: EditorView, linePrefix: string): boolean {
    const { from } = view.state.selection.main;
    const line = view.state.doc.lineAt(from);
    const cleaned = line.text.replace(
      /^(#{1,6}\s+|>\s+|-\s+\[[ x]\]\s+|-\s+|\d+\.\s+)/,
      ''
    );
    const replacement = `${linePrefix}${cleaned}`;
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: replacement },
      selection: { anchor: line.from + replacement.length },
    });
    view.focus();
    setBlockStyle(detectCurrentLineStyle(view));
    return true;
  }

  function clearFormattingOnSelection(view: EditorView): boolean {
    const { from, to } = view.state.selection.main;
    if (from === to) {
      return prefixCurrentLine(view, '');
    }
    const selected = view.state.sliceDoc(from, to);
    const stripped = selected
      .replace(/(\*\*|__|~~|`|\*|_)/g, '')
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/^(#{1,6}\s+|>\s+|-\s+\[[ x]\]\s+|-\s+|\d+\.\s+)/gm, '');
    view.dispatch({
      changes: { from, to, insert: stripped },
      selection: { anchor: from, head: from + stripped.length },
    });
    view.focus();
    return true;
  }

  function insertSnippet(view: EditorView, snippet: string): boolean {
    const { from, to } = view.state.selection.main;
    view.dispatch({
      changes: { from, to, insert: snippet },
      selection: { anchor: from + snippet.length },
    });
    view.focus();
    return true;
  }

  useEffect(() => {
    if (initialDir === 'ltr' || initialDir === 'rtl') {
      setEditorDir(initialDir);
      return;
    }
    if (typeof document !== 'undefined') {
      const htmlDir = document.documentElement.getAttribute('dir');
      if (htmlDir === 'ltr' || htmlDir === 'rtl') {
        setEditorDir(htmlDir);
      }
    }
  }, [initialDir]);

  useEffect(() => {
    if (!hostRef.current) return;

    const customShortcuts = keymap.of([
      {
        key: 'Mod-b',
        run: (v) => wrapSelection(v, '**', '**', t('sampleBold')),
      },
      {
        key: 'Mod-i',
        run: (v) => wrapSelection(v, '*', '*', t('sampleItalic')),
      },
      {
        key: 'Mod-k',
        run: (v) => wrapSelection(v, '[', '](https://)', t('sampleLink')),
      },
      {
        key: 'Mod-Alt-1',
        run: (v) => prefixCurrentLine(v, '# '),
      },
      {
        key: 'Mod-Alt-2',
        run: (v) => prefixCurrentLine(v, '## '),
      },
      {
        key: 'Mod-Alt-3',
        run: (v) => prefixCurrentLine(v, '### '),
      },
      {
        key: 'Mod-Shift-c',
        run: (v) => wrapSelection(v, '\n```ts\n', '\n```\n', 'const x = 1;'),
      },
      {
        key: 'Mod-s',
        preventDefault: true,
        run: () => {
          onSaveRef.current?.();
          return true;
        },
      },
      {
        key: 'Mod-Enter',
        preventDefault: true,
        run: () => {
          onPublishRef.current?.();
          return true;
        },
      },
      {
        key: 'Mod-\\',
        preventDefault: true,
        run: () => {
          onCycleRef.current?.();
          return true;
        },
      },
    ]);

    const state = EditorState.create({
      doc: value,
      extensions: [
        history(),
        EditorView.perLineTextDirection.of(true),
        EditorView.lineWrapping,
        fencedCodeBlockDirPlugin,
        cmPlaceholder(resolvedPlaceholder),
        markdown(),
        syntaxHighlighting(editorialHighlightStyle),
        customShortcuts,
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            setBlockStyle(detectCurrentLineStyle(update.view));
          }
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: hostRef.current,
    });

    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc.toString();
    if (value !== currentDoc) {
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: value },
      });
    }
  }, [value]);

  function runToolbarAction(fn: (v: EditorView) => void) {
    const view = viewRef.current;
    if (!view) return;
    fn(view);
  }

  function handleBlockStyleChange(next: LineBlockStyle) {
    setBlockStyle(next);
    runToolbarAction((v) => {
      if (next === 'h1') prefixCurrentLine(v, '# ');
      else if (next === 'h2') prefixCurrentLine(v, '## ');
      else if (next === 'h3') prefixCurrentLine(v, '### ');
      else if (next === 'quote') prefixCurrentLine(v, '> ');
      else prefixCurrentLine(v, '');
    });
  }

  async function uploadAndInsertFile(
    file: File,
    altText: string,
    asAttachment = false
  ) {
    setUploadingMedia(true);
    setUploadError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      if (altText.trim()) {
        form.append('altText', altText.trim());
      }

      const res = await fetch('/api/admin/media', {
        method: 'POST',
        body: form,
      });
      const data = await res.json();
      if (!res.ok) {
        setUploadError(data.error?.message ?? 'Media upload failed.');
        return;
      }

      const asset = data.asset as UploadedMediaInfo;
      const canonicalPath = `./media/${asset.storage_key}`;

      if (asset.kind === 'image' && !asAttachment) {
        const mdSnippet = `\n![${altText.trim()}](${canonicalPath})\n`;
        runToolbarAction((v) => insertSnippet(v, mdSnippet));
      } else {
        const mdSnippet = `[${asset.original_filename}](${canonicalPath})`;
        runToolbarAction((v) => insertSnippet(v, mdSnippet));
        onAttachmentUploaded?.(asset);
      }

      setPendingImageFile(null);
      setPendingAltText('');
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingMedia(false);
    }
  }

  function handleIncomingFile(file: File, forceAttachment = false) {
    setUploadError(null);
    const isImageMime =
      !forceAttachment &&
      file.type.startsWith('image/') &&
      !file.type.includes('svg');
    if (isImageMime) {
      setPendingImageFile(file);
      setPendingAltText(file.name.replace(/\.[a-z0-9]+$/i, ''));
    } else {
      void uploadAndInsertFile(file, '', true);
    }
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    handleIncomingFile(files[0]!);
  }

  function handlePaste(e: React.ClipboardEvent<HTMLDivElement>) {
    const files = e.clipboardData?.files;
    if (!files || files.length === 0) return;
    e.preventDefault();
    handleIncomingFile(files[0]!);
  }

  const editorFontClass =
    fontChoice === 'mono'
      ? 'cm-editor-mono'
      : fontChoice === 'sans'
        ? 'cm-editor-sans'
        : 'cm-editor-naskh';

  return (
    <div className="editor-document-sheet">
      {!hideToolbar && (
        <div className="gdocs-toolbar-shell sticky top-16 z-20 rounded-t-[8px]">
          <div
            role="toolbar"
            aria-label={t('contentLabel')}
            className="gdocs-toolbar"
          >
            {/* 1. Undo / Redo */}
            <button
              type="button"
              title={t('toolUndo')}
              onClick={() => runToolbarAction((v) => undo(v))}
              className="gdocs-tool-btn"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 14 4 9l5-5" />
                <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" />
              </svg>
            </button>
            <button
              type="button"
              title={t('toolRedo')}
              onClick={() => runToolbarAction((v) => redo(v))}
              className="gdocs-tool-btn"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m15 14 5-5-5-5" />
                <path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13" />
              </svg>
            </button>

            <span className="gdocs-divider" aria-hidden="true" />

            {/* 2. Paragraph / Heading Style Dropdown ("نص عادي ▾") */}
            <select
              value={blockStyle}
              onChange={(e) =>
                handleBlockStyleChange(e.target.value as LineBlockStyle)
              }
              aria-label="Text style"
              className="gdocs-select"
            >
              <option value="normal">{t('styleNormal')}</option>
              <option value="h1">{t('styleH1')}</option>
              <option value="h2">{t('styleH2')}</option>
              <option value="h3">{t('styleH3')}</option>
              <option value="quote">{t('styleQuote')}</option>
            </select>

            <span className="gdocs-divider" aria-hidden="true" />

            {/* 3. Font Family Dropdown ("Noto Naskh ▾") */}
            <select
              value={fontChoice}
              onChange={(e) =>
                setFontChoice(e.target.value as EditorFontChoice)
              }
              aria-label="Font family"
              className="gdocs-select"
            >
              <option value="naskh">{t('fontNaskh')}</option>
              <option value="sans">{t('fontPlexSans')}</option>
              <option value="mono">{t('fontPlexMono')}</option>
            </select>

            <span className="gdocs-divider" aria-hidden="true" />

            {/* 4. Font Size Stepper ("− [19] +") */}
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                title={t('fontSizeDec')}
                onClick={() =>
                  setFontSizePx((prev) => Math.max(13, prev - 1))
                }
                className="gdocs-tool-btn font-bold"
              >
                −
              </button>
              <span className="gdocs-size-box">{fontSizePx}</span>
              <button
                type="button"
                title={t('fontSizeInc')}
                onClick={() =>
                  setFontSizePx((prev) => Math.min(28, prev + 1))
                }
                className="gdocs-tool-btn font-bold"
              >
                +
              </button>
            </div>

            <span className="gdocs-divider" aria-hidden="true" />

            {/* 5. Text Formatting: Bold, Italic, Strikethrough/Underline, Inline Code Highlight */}
            <button
              type="button"
              title={t('toolBold')}
              onClick={() =>
                runToolbarAction((v) =>
                  wrapSelection(v, '**', '**', t('sampleBold'))
                )
              }
              className="gdocs-tool-btn font-bold text-sm"
            >
              B
            </button>
            <button
              type="button"
              title={t('toolItalic')}
              onClick={() =>
                runToolbarAction((v) =>
                  wrapSelection(v, '*', '*', t('sampleItalic'))
                )
              }
              className="gdocs-tool-btn italic font-serif text-sm"
            >
              I
            </button>
            <button
              type="button"
              title={t('toolStrikethrough')}
              onClick={() =>
                runToolbarAction((v) =>
                  wrapSelection(v, '~~', '~~', t('sampleBold'))
                )
              }
              className="gdocs-tool-btn line-through font-medium text-sm"
            >
              S
            </button>
            <button
              type="button"
              title={t('toolInlineCode')}
              onClick={() =>
                runToolbarAction((v) =>
                  wrapSelection(v, '`', '`', 'code')
                )
              }
              className="gdocs-tool-btn"
            >
              <span className="inline-flex flex-col items-center leading-none">
                <span className="font-semibold text-xs">A</span>
                <span className="w-3.5 h-0.5 bg-[var(--accent)] mt-0.5 rounded-full" />
              </span>
            </button>

            <span className="gdocs-divider" aria-hidden="true" />

            {/* 6. Insert Group: Link, Quote/Note, Image, Attachment, Table, Code Block */}
            <button
              type="button"
              title={t('toolLink')}
              onClick={() =>
                runToolbarAction((v) =>
                  wrapSelection(v, '[', '](https://)', t('sampleLink'))
                )
              }
              className="gdocs-tool-btn"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
              </svg>
            </button>
            <button
              type="button"
              title={t('toolQuote')}
              onClick={() =>
                runToolbarAction((v) => prefixCurrentLine(v, '> '))
              }
              className="gdocs-tool-btn"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                <line x1="12" y1="7" x2="12" y2="13" />
                <line x1="9" y1="10" x2="15" y2="10" />
              </svg>
            </button>
            <button
              type="button"
              title={t('toolImage')}
              disabled={uploadingMedia}
              onClick={() => imageInputRef.current?.click()}
              className="gdocs-tool-btn"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
            </button>
            <button
              type="button"
              title={t('toolAttachment')}
              disabled={uploadingMedia}
              onClick={() => attachmentInputRef.current?.click()}
              className="gdocs-tool-btn"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            </button>
            <button
              type="button"
              title={t('toolTable')}
              onClick={() =>
                runToolbarAction((v) => insertSnippet(v, t('sampleTable')))
              }
              className="gdocs-tool-btn"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <line x1="3" y1="9" x2="21" y2="9" />
                <line x1="3" y1="15" x2="21" y2="15" />
                <line x1="12" y1="3" x2="12" y2="21" />
              </svg>
            </button>
            <button
              type="button"
              title={t('toolCode')}
              onClick={() =>
                runToolbarAction((v) =>
                  wrapSelection(v, '\n```ts\n', '\n```\n', 'const x = 1;')
                )
              }
              className="gdocs-tool-btn font-mono text-xs"
            >
              {'</>'}
            </button>

            <span className="gdocs-divider" aria-hidden="true" />

            {/* 7. Lists, Indentation & Clear Formatting */}
            <button
              type="button"
              title={t('toolTask')}
              onClick={() =>
                runToolbarAction((v) => prefixCurrentLine(v, '- [ ] '))
              }
              className="gdocs-tool-btn"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m3 17 2 2 4-4" />
                <path d="m3 7 2 2 4-4" />
                <path d="M13 6h8" />
                <path d="M13 12h8" />
                <path d="M13 18h8" />
              </svg>
            </button>
            <button
              type="button"
              title={t('toolBullet')}
              onClick={() =>
                runToolbarAction((v) => prefixCurrentLine(v, '- '))
              }
              className="gdocs-tool-btn"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="9" y1="6" x2="20" y2="6" />
                <line x1="9" y1="12" x2="20" y2="12" />
                <line x1="9" y1="18" x2="20" y2="18" />
                <circle cx="4" cy="6" r="1.5" fill="currentColor" />
                <circle cx="4" cy="12" r="1.5" fill="currentColor" />
                <circle cx="4" cy="18" r="1.5" fill="currentColor" />
              </svg>
            </button>
            <button
              type="button"
              title={t('toolNumber')}
              onClick={() =>
                runToolbarAction((v) => prefixCurrentLine(v, '1. '))
              }
              className="gdocs-tool-btn"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="10" y1="6" x2="21" y2="6" />
                <line x1="10" y1="12" x2="21" y2="12" />
                <line x1="10" y1="18" x2="21" y2="18" />
                <path d="M4 6h1v4" />
                <path d="M4 10h2" />
                <path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" />
              </svg>
            </button>
            <button
              type="button"
              title={t('toolOutdent')}
              onClick={() => runToolbarAction((v) => indentLess(v))}
              className="gdocs-tool-btn"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="7 8 3 12 7 16" />
                <line x1="21" y1="12" x2="11" y2="12" />
                <line x1="21" y1="6" x2="11" y2="6" />
                <line x1="21" y1="18" x2="11" y2="18" />
              </svg>
            </button>
            <button
              type="button"
              title={t('toolIndent')}
              onClick={() => runToolbarAction((v) => indentMore(v))}
              className="gdocs-tool-btn"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 8 7 12 3 16" />
                <line x1="21" y1="12" x2="11" y2="12" />
                <line x1="21" y1="6" x2="11" y2="6" />
                <line x1="21" y1="18" x2="11" y2="18" />
              </svg>
            </button>
            <button
              type="button"
              title={t('toolClearFormat')}
              onClick={() =>
                runToolbarAction((v) => clearFormattingOnSelection(v))
              }
              className="gdocs-tool-btn"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 7V4h16v3" />
                <path d="M5 20h6" />
                <path d="M13 4 8 20" />
                <line x1="3" y1="3" x2="21" y2="21" />
              </svg>
            </button>

            <span className="gdocs-divider" aria-hidden="true" />

            {/* 8. Paragraph Direction Controls: RTL (¶←) & LTR (¶→) with active highlight */}
            <button
              type="button"
              title={t('toolDirRtl')}
              onClick={() => {
                setEditorDir('rtl');
                onDirChange?.('rtl');
              }}
              className={`gdocs-tool-btn ${
                editorDir === 'rtl' ? 'gdocs-tool-btn-active' : ''
              }`}
            >
              <span className="font-mono text-xs font-semibold">¶←</span>
            </button>
            <button
              type="button"
              title={t('toolDirLtr')}
              onClick={() => {
                setEditorDir('ltr');
                onDirChange?.('ltr');
              }}
              className={`gdocs-tool-btn ${
                editorDir === 'ltr' ? 'gdocs-tool-btn-active' : ''
              }`}
            >
              <span className="font-mono text-xs font-semibold">¶→</span>
            </button>

            <input
              ref={imageInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleIncomingFile(f, false);
                e.target.value = '';
              }}
            />

            <input
              ref={attachmentInputRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleIncomingFile(f, true);
                e.target.value = '';
              }}
            />
          </div>
        </div>
      )}

      {/* Inline Alt Text Prompt Dialog when an image is queued for upload (Phase 3 Final §7.3) */}
      {pendingImageFile && (
        <div className="p-3 border-b border-[var(--accent)] bg-[var(--surface)] space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--accent)]">
              🖼 {t('imageAltPromptLabel')} ({pendingImageFile.name})
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              dir="auto"
              value={pendingAltText}
              onChange={(e) => setPendingAltText(e.target.value)}
              placeholder={t('imageAltPlaceholder')}
              className="flex-1 min-w-[200px] px-2.5 py-1.5 border border-[var(--border)] rounded-[4px] bg-[var(--bg)]"
            />
            <button
              type="button"
              disabled={uploadingMedia}
              onClick={() =>
                void uploadAndInsertFile(pendingImageFile, pendingAltText, false)
              }
              className="px-3 py-1.5 rounded-[4px] bg-[var(--accent)] text-white font-medium cursor-pointer disabled:opacity-50"
            >
              {uploadingMedia ? t('uploadingMedia') : t('insertImageBtn')}
            </button>
            <button
              type="button"
              disabled={uploadingMedia}
              onClick={() =>
                void uploadAndInsertFile(pendingImageFile, '', false)
              }
              className="px-2.5 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] cursor-pointer disabled:opacity-50"
            >
              {t('skipAltBtn')}
            </button>
            <button
              type="button"
              disabled={uploadingMedia}
              onClick={() => {
                setPendingImageFile(null);
                setPendingAltText('');
              }}
              className="px-2 py-1.5 rounded-[4px] text-[var(--text-muted)] cursor-pointer"
            >
              {t('cancelUploadBtn')}
            </button>
          </div>
        </div>
      )}

      {uploadingMedia && !pendingImageFile && (
        <div className="px-3 py-1.5 border-b border-[var(--border)] bg-[var(--surface)] text-xs text-[var(--accent)] font-medium">
          ⏳ {t('uploadingMedia')}
        </div>
      )}

      {uploadError && (
        <div className="px-3 py-1.5 border-b border-[var(--danger)] bg-[var(--surface)] text-xs text-[var(--danger)] flex items-center justify-between">
          <span>{uploadError}</span>
          <button
            type="button"
            onClick={() => setUploadError(null)}
            className="px-1.5 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      <div
        ref={hostRef}
        dir={editorDir}
        onClick={(e) => {
          const view = viewRef.current;
          if (!view) return;
          if (e.target === hostRef.current) {
            view.focus();
          }
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={handleDrop}
        onPaste={handlePaste}
        style={
          {
            minHeight,
            '--cm-user-font-size': `${fontSizePx}px`,
          } as React.CSSProperties
        }
        className={`cursor-text ${editorFontClass}`}
      />
    </div>
  );
}
