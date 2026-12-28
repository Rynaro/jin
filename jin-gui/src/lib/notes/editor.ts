/**
 * lib/notes/editor.ts — CM6 single full-pane source editor.
 *
 * API: mountEditor(parent, opts) → EditorHandle
 *
 * Architecture (H2 from spec §6): module owns the CM6 surface, toolbar, debounce, and UI
 * chrome; the controller owns persistence and the caret-safe out-of-band reconcile (via
 * the onSave callback). Extensions are composed in Compartments for live-preview fast-follow
 * (no on-disk-format or save-flow change needed to add decorations later — §7 D-MODULE).
 *
 * Apple-Notes-style layout (post-restyle):
 *   - Formatting toolbar (flex-shrink:0) directly below the note title
 *   - Scroll region (flex:1; overflow-y:auto) containing the CM6 editor canvas and
 *     reading-view wrapper; callers prepend meta and append links/actions to it via
 *     the '.cm-scroll-region' element inside parent
 *   - Compact writing footer (flex-shrink:0) showing the live word count,
 *     on-demand document details, writing tools, and save status
 *
 * Reading-view toggle (S2): button inside the formatting toolbar switches the scroll region
 * between the CM6 editor and a read-only rendered view via renderMarkdownFragment (the
 * chokepoint). Flush is called before toggling so no edit is lost. The reading view NEVER
 * uses innerHTML of raw markdown.
 *
 * Autosave (S3): debounced 600 ms after the last doc change; flush on blur / note-switch /
 * reading-view toggle / destroy. onSave is provided by the controller and handles editNote +
 * out-of-band metadata reconcile without re-mounting the editor (caret-safe).
 *
 * This module imports renderMarkdownFragment from markdown.ts (the chokepoint) and NEVER
 * imports markdown-it or dompurify directly (enforced by G-CHOKEPOINT).
 */

import { EditorState, Compartment, Prec, Transaction } from '@codemirror/state';
import { EditorView, keymap, placeholder as placeholderExt, type ViewUpdate } from '@codemirror/view';
import {
  history,
  isolateHistory,
  defaultKeymap,
  historyKeymap,
  indentMore,
  indentLess,
} from '@codemirror/commands';
import { syntaxHighlighting, HighlightStyle, indentUnit, LanguageDescription, syntaxTree } from '@codemirror/language';
import {
  markdown,
  markdownLanguage,
  insertNewlineContinueMarkup,
  deleteMarkupBackward,
} from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, completionStatus } from '@codemirror/autocomplete';
import { tags } from '@lezer/highlight';
import type { SyntaxNode } from '@lezer/common';
import { renderMarkdownFragment, hydrateManagedImages, markdownHeadings, type MarkdownHeading } from './markdown';
import { resolveImageAttachment } from '../../invoke';
import { requestNextCardPreview } from './linkPreview';
import { canPromoteLinkCard, jinLivePreview, jinCodeBlockBackground, jinManagedImagePreview, jinSourceEmbedPreview, jinTablePreview, revealManagedImageSource, revealSourceEmbedSource, taskCheckboxClickHandler } from './livePreview';
import { formatManagedImageSource, parseManagedImageSource } from './imageLayout';
import { formatEmbedSource, parseEmbedSource } from './embedSource';
import { parseEmbedPresentation } from './embedPresentation';
import { jinFocusMode } from './focusMode';
import { typewriterExtender } from './typewriter';
import { initIcons } from '../icons';
import { confirmExternalLink, normalizeExternalUrl } from '../ui/externalLinks';
import { dismissSlashCommands, noteSlashCompletions, slashCommandDismissal } from './slashCommands';
import { Ellipsis, createElement as createLucideElement } from 'lucide';
import { NOTES_CONTENT_ROOT_CLASS, NOTES_CONTENT_VERSION, applyNotesContentContract } from '../../design-system/notes-content';

// ── Public types ──────────────────────────────────────────────────────────────

/** Handle returned by mountEditor; exposes the editor lifecycle + test seam. */
export interface EditorHandle {
  /** Get the current document text. */
  getDoc(): string;
  /** Replace the document text. Call on note-switch only — NEVER on the autosave path. */
  setDoc(next: string): void;
  /** Insert text at the current selection and leave the caret after it. */
  insertText(text: string): void;
  /** Insert verified managed-image Markdown as its own note block. */
  insertManagedImages(markdown: string[]): void;
  /** Focus the CM6 editor surface. */
  focus(): void;
  /** Pause or resume autosave without destroying the editor or altering its document. */
  setAutosavePaused(paused: boolean): void;
  /**
   * Cancel the debounce timer and save NOW if there are pending changes.
   * Called on: editor blur, note switch, reading-view toggle, destroy.
   */
  flush(): Promise<void>;
  /** Destroy the editor and release resources. */
  destroy(): void;
  /** Test seam: get the EditorView instance for caret / identity assertions. */
  getView(): EditorView;
}

export interface MountEditorOptions {
  /** Initial document text. */
  doc: string;
  /**
   * Controller-provided persistence callback. Called debounced (600 ms) or on flush.
   * Must NOT call renderNoteDetail / setDoc — the caret-safe contract (§5 of spec).
   * Should throw on error so the module can show "Save failed".
   */
  onSave: (doc: string) => Promise<void>;
  /** If true, disable editing (read-only mode). Defaults to false. */
  readOnly?: boolean;
  /** Opens the app-owned attachment picker. The caller owns the async bridge. */
  onAddAttachment?: () => void;
  /** Stores clipboard or dropped image data and returns its portable Markdown. */
  onImportImage?: (name: string, bytes: number[]) => Promise<string | null>;
  onCreateTask?: (excerpt: string) => void;
}

export interface CompactEditorHandle {
  getDoc(): string;
  setDoc(next: string): void;
  focus(): void;
  destroy(): void;
}

export interface MountCompactEditorOptions {
  doc?: string;
  placeholder?: string;
  onChange?: (doc: string) => void;
}

export type NoteOutlineItem = MarkdownHeading;
export const noteOutline = markdownHeadings;

export function managedImageInsertion(doc: string, from: number, to: number, markdown: string[]): { insert: string; caret: number } | null {
  if (!markdown.length || !markdown.every(source => parseManagedImageSource(source))) return null;
  const before = doc.slice(0, from);
  const after = doc.slice(to);
  const prefix = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const suffix = after.startsWith('\n\n') ? '' : '\n\n';
  const images = markdown.join('\n\n');
  return { insert: `${prefix}${images}${suffix}`, caret: from + prefix.length + images.length + suffix.length };
}

type WritingPreferences = {
  typeface: 'serif' | 'sans';
  width: 'comfortable' | 'wide';
  focus: boolean;
  typewriter: boolean;
};
const WRITING_PREFERENCES_KEY = 'jin.notes.writing-preferences.v1';
const DEFAULT_WRITING_PREFERENCES: WritingPreferences = { typeface: 'serif', width: 'comfortable', focus: false, typewriter: false };

function loadWritingPreferences(): WritingPreferences {
  try {
    const parsed = JSON.parse(localStorage.getItem(WRITING_PREFERENCES_KEY) ?? '{}') as Partial<WritingPreferences>;
    return {
      typeface: parsed.typeface === 'sans' ? 'sans' : 'serif',
      width: parsed.width === 'wide' ? 'wide' : 'comfortable',
      focus: parsed.focus === true,
      typewriter: parsed.typewriter === true,
    };
  } catch { return { ...DEFAULT_WRITING_PREFERENCES }; }
}

function saveWritingPreferences(preferences: WritingPreferences): void {
  try { localStorage.setItem(WRITING_PREFERENCES_KEY, JSON.stringify(preferences)); } catch { /* Storage can be unavailable in private contexts. */ }
}

// ── Code language descriptors (lazy-loaded grammars via @codemirror/language-data) ─
// Exported for testing: assert NOTE_CODE_LANGUAGES is non-empty and that
// LanguageDescription.matchLanguageName resolves known languages (e.g. 'js', 'python').
// Removing codeLanguages wiring causes the G-CODE-EDITOR-LANGS gate to fail.
export const NOTE_CODE_LANGUAGES = languages;

// Re-export LanguageDescription so tests can call matchLanguageName without
// importing @codemirror/language directly in the test file.
export { LanguageDescription };

// ── Hand-rolled HighlightStyle (no theme dependency, uses CSS custom props) ──
// Exported for testing (assert the extension is defined and has entries).

export const jinHighlightStyle = HighlightStyle.define([
  // Heading content — larger + bold, scaling from h1 → h6
  { tag: tags.heading1, fontFamily: 'var(--notes-prose-font)', fontSize: 'var(--notes-content-h1-size)', lineHeight: 'var(--notes-content-h1-line)', fontWeight: '600', color: 'var(--notes-writing-ink)' },
  { tag: tags.heading2, fontFamily: 'var(--notes-prose-font)', fontSize: 'var(--notes-content-h2-size)', lineHeight: 'var(--notes-content-h2-line)', fontWeight: '600', color: 'var(--notes-writing-ink)' },
  { tag: tags.heading3, fontFamily: 'var(--notes-prose-font)', fontSize: 'var(--notes-content-h3-size)', lineHeight: 'var(--notes-content-h3-line)', fontWeight: '600', color: 'var(--notes-writing-ink)' },
  { tag: tags.heading4, fontFamily: 'var(--notes-prose-font)', fontSize: 'var(--notes-content-h3-size)', lineHeight: 'var(--notes-content-h3-line)', fontWeight: '600', color: 'var(--notes-writing-ink)' },
  { tag: tags.heading5, fontFamily: 'var(--notes-prose-font)', fontSize: 'var(--notes-content-h5-size)', lineHeight: 'var(--notes-content-h5-line)', fontWeight: '600', color: 'var(--notes-writing-ink)' },
  { tag: tags.heading6, fontFamily: 'var(--notes-prose-font)', fontSize: 'var(--notes-content-h6-size)', lineHeight: 'var(--notes-content-h6-line)', fontWeight: '600', color: 'var(--notes-writing-ink)' },
  // Inline formatting
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  // Inline code / monospace — tinted bg
  { tag: tags.monospace, class: 'cm-inline-code' },
  // Blockquote content
  { tag: tags.quote, color: 'var(--notes-writing-muted)', fontStyle: 'italic' },
  // Markup markers (**, *, #, >, etc.) — subtle, visually recessive
  { tag: tags.meta, color: 'var(--label-tertiary)' },
  { tag: tags.processingInstruction, color: 'var(--label-tertiary)' },
  // Links and URLs
  { tag: tags.link, color: 'var(--accent)' },
  { tag: tags.url, color: 'var(--accent)' },
  // (tags.code does not exist in @lezer/highlight; inline code uses tags.monospace above)

  // ── Code-token entries (fenced code blocks via codeLanguages grammars) ──────
  // Palette mirrors the reading-view hljs-* CSS (D-THEME-CONSISTENCY) so both
  // surfaces show the same colors from the same var(--*) tokens.

  // Keywords / control flow / module / definition keywords → --system-pink
  { tag: tags.keyword, color: 'var(--system-pink)' },
  { tag: tags.controlKeyword, color: 'var(--system-pink)' },
  { tag: tags.moduleKeyword, color: 'var(--system-pink)' },
  { tag: tags.operatorKeyword, color: 'var(--system-pink)' },
  { tag: tags.definitionKeyword, color: 'var(--system-pink)' },
  { tag: tags.modifier, color: 'var(--system-pink)' },

  // Strings → --system-green
  { tag: tags.string, color: 'var(--system-green)' },
  { tag: tags.special(tags.string), color: 'var(--system-green)' },
  { tag: tags.docString, color: 'var(--system-green)' },

  // Numbers, booleans, atoms, null → --system-orange
  { tag: tags.number, color: 'var(--system-orange)' },
  { tag: tags.bool, color: 'var(--system-orange)' },
  { tag: tags.atom, color: 'var(--system-orange)' },
  { tag: tags.null, color: 'var(--system-orange)' },

  // Comments → --label-tertiary (italic for readability)
  { tag: tags.comment, color: 'var(--label-tertiary)', fontStyle: 'italic' },
  { tag: tags.lineComment, color: 'var(--label-tertiary)', fontStyle: 'italic' },
  { tag: tags.blockComment, color: 'var(--label-tertiary)', fontStyle: 'italic' },
  { tag: tags.docComment, color: 'var(--label-tertiary)', fontStyle: 'italic' },

  // Types, class names, namespaces → --system-teal
  { tag: tags.typeName, color: 'var(--system-teal)' },
  { tag: tags.className, color: 'var(--system-teal)' },
  { tag: tags.namespace, color: 'var(--system-teal)' },
  { tag: tags.standard(tags.typeName), color: 'var(--system-teal)' },

  // Function names → --accent
  { tag: tags.function(tags.variableName), color: 'var(--accent)' },
  { tag: tags.function(tags.propertyName), color: 'var(--accent)' },
  { tag: tags.labelName, color: 'var(--accent)' },

  // Variables and properties → --label
  { tag: tags.variableName, color: 'var(--label)' },
  { tag: tags.propertyName, color: 'var(--label)' },

  // Attribute names → --system-indigo
  { tag: tags.attributeName, color: 'var(--system-indigo)' },

  // Operators, punctuation, brackets → --label-secondary
  { tag: tags.operator, color: 'var(--label-secondary)' },
  { tag: tags.punctuation, color: 'var(--label-secondary)' },
  { tag: tags.bracket, color: 'var(--label-secondary)' },
  { tag: tags.separator, color: 'var(--label-secondary)' },
  { tag: tags.derefOperator, color: 'var(--label-secondary)' },

  // Regular expressions, escape sequences → --system-red
  { tag: tags.regexp, color: 'var(--system-red)' },
  { tag: tags.escape, color: 'var(--system-red)' },
]);

// ── Calm-typography EditorView.theme (references token vars, never raw hex) ──
// Full-width: no maxWidth / margin:auto. Outer scroll region handles scrolling.

const jinEditorTheme = EditorView.theme({
  '&': {
    // No fixed height — editor grows with content inside the scroll region
    background: 'var(--notes-writing-paper)',
    fontFamily: 'var(--notes-prose-font)',
    fontSize: 'var(--notes-prose-size)',
  },
  '.cm-scroller': {
    // outer .cm-scroll-region handles scrolling — no double-scroll
    overflow: 'visible',
  },
  '.cm-content': {
    caretColor: 'var(--agenda-indigo)',
    fontFamily: 'var(--notes-prose-font)',
    fontSize: 'var(--notes-prose-size)',
    lineHeight: 'var(--notes-prose-line)',
    maxWidth: '100%',
    margin: '0',
    padding: 'var(--space-1) 0 var(--space-8)',
    minHeight: 'calc(100vh - 200px)',
    wordBreak: 'break-word',
    overflowWrap: 'anywhere',
  },
  '.cm-line': {
    padding: '0',
  },
  // Inline code is a semantic span from the Markdown parser. Keep its compact
  // wash separate from .cm-code-line, which is reserved for fenced blocks.
  '.cm-inline-code': {
    backgroundColor: 'var(--notes-code-wash)',
    borderRadius: 'var(--radius-sm)',
    color: 'var(--label-secondary)',
    fontFamily: 'var(--font-mono)',
    fontSize: '0.9em',
    padding: '0.1em 0.28em',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '&.cm-focused .cm-selectionBackground': {
    backgroundColor: 'var(--notes-selection-tint)',
  },
  '.cm-selectionBackground': {
    backgroundColor: 'var(--notes-selection-tint)',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--agenda-indigo)',
  },
  '.cm-placeholder': {
    color: 'var(--label-tertiary)',
    fontStyle: 'italic',
  },
  // ── Live-preview list glyphs (K-LPL-A) ─────────────────────────────────
  // Glyph baseline and color aligned with surrounding text using token vars only.
  '.cm-bullet-glyph': {
    color: 'var(--label-tertiary)',
    lineHeight: 'inherit',
    verticalAlign: 'baseline',
  },
  '.cm-task-glyph': {
    color: 'var(--label-tertiary)',
    cursor: 'pointer',
    lineHeight: 'inherit',
    verticalAlign: 'baseline',
  },
  '.cm-task-glyph--checked': {
    color: 'var(--accent)',
  },
  // ── Live-preview link label (LPK-2) ─────────────────────────────────────
  // Collapsed [label](url) shows the label styled as a link. No cursor:pointer
  // in v1 — click positions the caret (edit-on-click), not open-on-click.
  // Clickable-open is increment #2.5 (D-CLICKABLE / fast_follow_2_5_plumbing).
  '.cm-link-label': {
    color: 'var(--accent)',
    textDecoration: 'underline',
  },
  // ── Live-preview blockquote bar (LPQ-2) ─────────────────────────────────
  // Left vertical rule + inline indent. Mirrors the reading-view blockquote bar
  // (browse.css:516-521) for visual parity. Uses logical properties for RTL
  // safety. NO color: tags.quote (editor.ts:104) already styles the text italic
  // + var(--label-secondary); .cm-blockquote-line must not re-set color to
  // avoid double-muting (D-QUOTE-STYLE). Token vars only — never raw hex.
  '.cm-blockquote-line': {
    borderInlineStart: '3px solid var(--notes-quote-rule)',
    paddingInlineStart: 'var(--space-2)',
  },
  // ── Fenced-code contained block (D-CODE-BG) ──────────────────────────────
  // Renders fenced/indented code blocks as a contained, rounded, monospace
  // card that matches Read-mode's .cm-reading-wrapper pre surface.
  //
  // Background token decision: --fill-quaternary is kept rather than
  // --bg-secondary (Read mode's value) because in dark mode both
  // --editor-canvas and --bg-secondary resolve to #1c1c1e, making a
  // --bg-secondary block invisible against the canvas. --fill-quaternary is
  // always a relative translucent fill (rgba(116,116,128,0.18) dark /
  // 0.08 light), so it stays visible in both appearances without per-mode
  // overrides. This is a deliberate divergence from the Read-mode token;
  // surface parity (shape, mono, padding) is achieved; exact bg parity is not.
  //
  // Font-size: not reduced (no fontSize rule). Read mode uses
  // --text-caption1-size (0.75rem) which is too small to comfortably edit;
  // the editor inherits 1.125rem from .cm-content, giving a legible edit size.
  '.cm-code-line': {
    backgroundColor: 'var(--notes-code-wash)',
    fontFamily: 'var(--font-mono)',
    paddingInline: 'var(--space-2)',
  },
  // Top radius + padding on the first line of each block.
  '.cm-code-line.cm-code-line--first': {
    borderTopLeftRadius: 'var(--radius-sm)',
    borderTopRightRadius: 'var(--radius-sm)',
    paddingTop: 'var(--space-1)',
  },
  // Bottom radius + padding on the last line of each block.
  '.cm-code-line.cm-code-line--last': {
    borderBottomLeftRadius: 'var(--radius-sm)',
    borderBottomRightRadius: 'var(--radius-sm)',
    paddingBottom: 'var(--space-1)',
  },
  // ── Focus mode dim (COZY-1) ─────────────────────────────────────────────
  // Dims non-active lines. opacity 0.4 keeps text legible; transition softens
  // the shift as the caret moves between lines. Active line has NO class → full opacity.
  '.cm-dim': {
    opacity: '0.4',
    transition: 'opacity 120ms var(--ease-standard)',
  },
  // ── Typewriter scrolling bottom padding (COZY-2) ─────────────────────────
  // Adds 50vh bottom space so the last line can reach center when typewriter is ON.
  // Keyed on '.cm-content.cm-typewriter' (specificity > base '.cm-content') so the
  // rule wins and adds no dead space when typewriter is OFF (class absent).
  '.cm-content.cm-typewriter': {
    paddingBottom: '50vh',
  },
});

const jinCompactEditorTheme = EditorView.theme({
  '&': {
    background: 'transparent',
    color: 'var(--label)',
    fontFamily: 'var(--font-text)',
    fontSize: 'var(--text-body-size)',
  },
  '.cm-scroller': { overflow: 'auto', maxHeight: '240px' },
  '.cm-content': {
    minHeight: '150px',
    padding: 'var(--space-2) var(--space-3)',
    caretColor: 'var(--accent)',
    lineHeight: 'var(--text-body-line)',
  },
  '.cm-line:first-child': {
    color: 'var(--ink-primary)',
    fontFamily: 'var(--font-display)',
    fontSize: 'var(--text-title3-size)',
    fontWeight: 'var(--display-title-weight)',
    lineHeight: 'var(--text-title3-line)',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-placeholder': { color: 'var(--label-tertiary)' },
  '.cm-selectionBackground': { backgroundColor: 'var(--fill-secondary)' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)' },
});

/**
 * A deliberately small, manual-save CodeMirror surface for quick note entry.
 * It shares Jin's Markdown language, highlighting, editing keys, and first-line
 * title treatment without bringing the full note screen's toolbar/autosave UI.
 */
export function mountCompactEditor(parent: HTMLElement, options: MountCompactEditorOptions = {}): CompactEditorHandle {
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: options.doc ?? '',
      extensions: [
        markdown({ base: markdownLanguage, codeLanguages: NOTE_CODE_LANGUAGES }),
        syntaxHighlighting(jinHighlightStyle),
        history(),
        closeBrackets(),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': 'Note editor; first line becomes the title' }),
        placeholderExt(options.placeholder ?? 'Title\nStart writing…'),
        keymap.of([
          { key: 'Tab', run: indentMore, shift: indentLess },
          { key: 'Enter', run: insertNewlineContinueMarkup },
          { key: 'Backspace', run: deleteMarkupBackward },
          ...closeBracketsKeymap,
          ...historyKeymap,
          ...defaultKeymap,
        ]),
        jinCompactEditorTheme,
        EditorView.updateListener.of((update: ViewUpdate) => {
          if (update.docChanged) options.onChange?.(update.state.doc.toString());
        }),
      ],
    }),
  });

  return {
    getDoc: () => view.state.doc.toString(),
    setDoc: (next: string) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } }),
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  };
}

// ── Formatting commands (exported for unit testing) ───────────────────────────

/**
 * toggleInlineWrap — wrap / unwrap the current selection with a delimiter string.
 * If the selection is already wrapped (delimiter before AND after), unwraps.
 * Otherwise wraps. Used for bold (**), italic (*), strikethrough (~~), code (`).
 */
export function toggleInlineWrap(delimiter: string) {
  return (view: EditorView): boolean => {
    const { state, dispatch } = view;
    const sel = state.selection.main;
    const n = delimiter.length;
    const before = state.sliceDoc(Math.max(0, sel.from - n), sel.from);
    const after = state.sliceDoc(sel.to, Math.min(state.doc.length, sel.to + n));

    if (before === delimiter && after === delimiter) {
      // Unwrap: remove delimiters on both sides
      dispatch(
        state.update({
          changes: [
            { from: sel.from - n, to: sel.from, insert: '' },
            { from: sel.to, to: sel.to + n, insert: '' },
          ],
          selection: { anchor: sel.from - n, head: sel.to - n },
          scrollIntoView: true,
        })
      );
    } else {
      // Wrap: insert delimiters around selection
      dispatch(
        state.update({
          changes: [
            { from: sel.from, insert: delimiter },
            { from: sel.to, insert: delimiter },
          ],
          selection: { anchor: sel.from + n, head: sel.to + n },
          scrollIntoView: true,
        })
      );
    }
    return true;
  };
}

/**
 * toggleLink — insert [selection]() with caret in the url slot.
 * If there's already a selection it becomes the link label.
 */
export function toggleLink(view: EditorView): boolean {
  const { state, dispatch } = view;
  const sel = state.selection.main;
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(sel.head, -1);
  while (node && node.name !== 'Link') node = node.parent;
  const existingUrl = node?.getChild('URL');
  if (existingUrl) {
    dispatch(state.update({ selection: { anchor: existingUrl.from, head: existingUrl.to }, scrollIntoView: true }));
    return true;
  }
  const selectedText = state.sliceDoc(sel.from, sel.to);
  const insert = `[${selectedText}]()`;

  dispatch(
    state.update({
      changes: { from: sel.from, to: sel.to, insert },
      // Caret lands inside the () — after the closing ]( and before )
      selection: { anchor: sel.from + selectedText.length + 3 },
      scrollIntoView: true,
    })
  );
  return true;
}

/** Resolve a link from the current CM document, never from an old DOM position. */
export function linkAtPosition(state: EditorState, position: number): string | null {
  if (isCodePosition(state, position)) return null;
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(Math.max(0, Math.min(position, state.doc.length)), -1);
  while (node && node.name !== 'Link' && node.name !== 'URL' && node.name !== 'Autolink') node = node.parent;
  if (node?.name === 'URL' && node.parent?.name === 'Image') return null;
  const url = node?.name === 'URL' ? node : node?.getChild('URL');
  return url && /^https?:\/\//i.test(state.sliceDoc(url.from, url.to)) ? state.sliceDoc(url.from, url.to) : null;
}

function linkSourceRange(state: EditorState, from: number): { from: number; to: number } | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(Math.max(0, Math.min(from + 1, state.doc.length)), 1);
  while (node && node.name !== 'Link' && node.name !== 'URL' && node.name !== 'Autolink') node = node.parent;
  return node ? { from: node.from, to: node.to } : null;
}

/** Toggle one parser-validated Markdown link or bare HTTP(S) URL. */
export function toggleLinkCard(view: EditorView, from: number): boolean {
  let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(from + 1, 1);
  while (node && node.name !== 'Link' && node.name !== 'URL' && node.name !== 'Autolink') node = node.parent;
  if (node?.name === 'URL' && node.parent?.name === 'Link') node = node.parent;
  if (node?.name === 'URL' && node.parent?.name === 'Autolink') node = node.parent;
  const bareUrl = node?.name === 'URL';
  const url = bareUrl ? node : node?.getChild('URL');
  if (!node || !url || !/^https?:\/\//i.test(view.state.sliceDoc(url.from, url.to))) return false;
  const title = bareUrl ? null : node.getChild('LinkTitle');
  const source = view.state.sliceDoc(node.from, node.to);
  let insert: string; let selection: number; let cardFrom = node.from;
  const titleSource = title ? view.state.sliceDoc(title.from, title.to) : '';
  const presentation = title ? parseEmbedPresentation(titleSource.slice(1, -1)) : null;
  if (!presentation?.hasCard && !canPromoteLinkCard(node)) return false;
  const promoting = !presentation?.hasCard;
  if (!title) {
    const before = view.state.sliceDoc(0, node.from); const after = view.state.sliceDoc(node.to, view.state.doc.length);
    const prefix = before && !before.endsWith('\n\n') ? '\n\n' : '';
    // A trailing editable line moves the selection off a newly created EOF card,
    // so its preview is visible immediately while the writer can keep typing.
    const suffix = after ? (after.startsWith('\n\n') ? '' : '\n\n') : '\n';
    const card = bareUrl ? `[${source}](${source} "jin-card")` : `${source.slice(0, -1)} "jin-card")`;
    cardFrom = node.from + prefix.length;
    insert = `${prefix}${card}${suffix}`; selection = cardFrom + card.length + 1;
  } else if (presentation?.hasCard) {
    if (view.state.doc.lineAt(node.from).text.trim() !== source) return false;
    const label = source.slice(1, source.indexOf(']('));
    let host = '';
    try { host = new URL(view.state.sliceDoc(url.from, url.to)).host; } catch { /* parser already validates the scheme */ }
    // Older automatic cards used the destination hostname as their label.
    // Returning to inline restores the complete original URL, while authored
    // labels and titles retain their exact Markdown representation.
    if (!presentation.authoredTitleSource && label === host) {
      insert = view.state.sliceDoc(url.from, url.to);
      selection = node.from + insert.length;
    } else {
      const titleText = presentation.authoredTitleSource ? ` ${titleSource[0]}${presentation.authoredTitleSource}${titleSource.at(-1)}` : '';
      insert = `${source.slice(0, title.from - node.from).replace(/\s$/, '')}${titleText}${source.slice(title.to - node.from)}`;
      selection = node.from + 1;
    }
  } else {
    const delimiter = titleSource[0];
    const titleContent = titleSource.slice(1, -1);
    const card = `${source.slice(0, title.from - node.from)}${delimiter}${titleContent} | jin-card${titleSource.at(-1)}${source.slice(title.to - node.from)}`;
    const before = view.state.sliceDoc(0, node.from); const after = view.state.sliceDoc(node.to, view.state.doc.length);
    const prefix = before && !before.endsWith('\n\n') ? '\n\n' : '';
    const suffix = after ? (after.startsWith('\n\n') ? '' : '\n\n') : '\n';
    cardFrom = node.from + prefix.length;
    insert = `${prefix}${card}${suffix}`; selection = cardFrom + card.length + 1;
  }
  if (promoting) requestNextCardPreview(view, cardFrom, view.state.sliceDoc(url.from, url.to));
  view.dispatch({ changes: { from: node.from, to: node.to, insert }, selection: { anchor: selection }, scrollIntoView: true }); view.focus(); return true;
}

function isCodePosition(state: EditorState, position: number): boolean {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(Math.max(0, Math.min(position, state.doc.length)), -1);
  while (node) {
    if (['FencedCode', 'CodeBlock', 'InlineCode', 'CodeText'].includes(node.name)) return true;
    node = node.parent;
  }
  return false;
}

/** Return one replacement for a single safe URL paste, or let CM paste normally. */
export function composedLinkPaste(state: EditorState, clipboard: string): { from: number; to: number; insert: string } | null {
  if (clipboard.includes('\n') || clipboard.includes('\r') || state.selection.ranges.length !== 1) return null;
  const rawUrl = clipboard.trim();
  const safe = normalizeExternalUrl(rawUrl);
  if (!safe) return null;
  const selection = state.selection.main;
  if (isCodePosition(state, selection.from) || isCodePosition(state, selection.to)) return null;
  const href = safe.replace(/\(/g, '%28').replace(/\)/g, '%29');
  if (!selection.empty) {
    // Mod-K selects the destination of an existing Markdown link. Recognize
    // the URL child itself (including either boundary) before treating a
    // selection as label text, so pasted URLs replace the destination in place.
    let selectedUrl: SyntaxNode | null = null;
    for (const [position, side] of [[selection.from, 1], [selection.to, -1]] as const) {
      let node: SyntaxNode | null = syntaxTree(state).resolveInner(position, side);
      while (node && node.name !== 'Link') node = node.parent;
      const url = node?.getChild('URL');
      if (url && selection.from >= url.from && selection.to <= url.to) {
        selectedUrl = url;
        break;
      }
    }
    if (selectedUrl) return { from: selectedUrl.from, to: selectedUrl.to, insert: href };
    const selected = state.sliceDoc(selection.from, selection.to);
    if (!selected || selected.includes('\n')) return null;
    let containsCode = false;
    syntaxTree(state).iterate({ from: selection.from, to: selection.to, enter(node) {
      if (['InlineCode', 'CodeText', 'FencedCode', 'CodeBlock'].includes(node.name)) containsCode = true;
    } });
    if (containsCode) return null;
    const label = selected.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
    return { from: selection.from, to: selection.to, insert: `[${label}](${href})` };
  }
  const line = state.doc.lineAt(selection.from);
  if (line.text.trim() !== '') return null;
  // A pasted destination is prose first. Writers can promote this exact
  // occurrence through its contextual menu after seeing it in the note.
  return { from: line.from, to: line.to, insert: rawUrl };
}

/** Insert a small, useful GFM table and place the selection in its first header. */
export function insertTable(view: EditorView): boolean {
  const { state, dispatch } = view;
  const sel = state.selection.main;
  const prefix = sel.from > 0 && state.sliceDoc(sel.from - 1, sel.from) !== '\n' ? '\n\n' : '';
  // A table is a block.  Preserve the text after the selection as a new block
  // too, otherwise inserting at BOF or in the middle of prose makes that prose
  // part of the final table row.
  const suffix = sel.to < state.doc.length && state.sliceDoc(sel.to, sel.to + 1) !== '\n' ? '\n\n' : '';
  const table = '| Heading 1 | Heading 2 |\n| --- | --- |\n| Cell | Cell |';
  dispatch(state.update({
    changes: { from: sel.from, to: sel.to, insert: `${prefix}${table}${suffix}` },
    selection: { anchor: sel.from + prefix.length + 2, head: sel.from + prefix.length + 11 },
    scrollIntoView: true,
  }));
  return true;
}

/**
 * setHeading — set an ATX heading level on the current line.
 * Running the same level twice toggles the heading off (removes the markers).
 * Never stacks heading markers.
 */
export function setHeading(level: number) {
  return (view: EditorView): boolean => {
    const { state, dispatch } = view;
    const sel = state.selection.main;
    const line = state.doc.lineAt(sel.head);
    const lineText = line.text;

    // Detect existing heading level and strip it
    const existingMatch = /^(#{1,6})\s+/.exec(lineText);
    const existingLevel = existingMatch ? existingMatch[1].length : 0;
    const contentWithoutHeading = lineText.replace(/^#{1,6}\s+/, '');

    let newText: string;
    if (existingLevel === level) {
      // Same level: toggle off (plain text)
      newText = contentWithoutHeading;
    } else {
      // Set or change heading level
      newText = `${'#'.repeat(level)} ${contentWithoutHeading}`;
    }

    // Preserve relative caret position within the line content
    const oldPrefixLen = existingLevel > 0 ? existingLevel + 1 : 0; // '# ' = level + 1 char
    const newPrefixLen = existingLevel === level ? 0 : level + 1;
    const contentOffset = Math.max(0, sel.head - line.from - oldPrefixLen);
    const newAnchor = Math.min(line.from + newPrefixLen + contentOffset, line.from + newText.length);

    dispatch(
      state.update({
        changes: { from: line.from, to: line.to, insert: newText },
        selection: { anchor: newAnchor },
        scrollIntoView: true,
      })
    );
    return true;
  };
}

/**
 * toggleLinePrefix — toggle a block-level prefix ('- ', '1. ', '- [ ] ', '> ')
 * on the current line or all lines covered by the selection.
 *
 * If ALL covered lines already start with the prefix, the prefix is removed.
 * Otherwise the prefix is added to lines that don't yet have it.
 * Exported so the toolbar buttons and future keybindings can reuse it.
 */
export function toggleLinePrefix(view: EditorView, prefix: string): boolean {
  const { state, dispatch } = view;
  const sel = state.selection.main;

  const startLine = state.doc.lineAt(sel.from);
  const endLine = state.doc.lineAt(sel.to);

  const lines: Array<{ from: number; text: string }> = [];
  for (let i = startLine.number; i <= endLine.number; i++) {
    const line = state.doc.line(i);
    lines.push({ from: line.from, text: line.text });
  }

  const allHavePrefix = lines.every((l) => l.text.startsWith(prefix));

  const changes: Array<{ from: number; to?: number; insert: string }> = [];
  for (const l of lines) {
    if (allHavePrefix) {
      // Remove prefix
      changes.push({ from: l.from, to: l.from + prefix.length, insert: '' });
    } else if (!l.text.startsWith(prefix)) {
      // Add prefix to lines that don't have it
      changes.push({ from: l.from, insert: prefix });
    }
  }

  if (changes.length > 0) {
    const changeSet = state.changes(changes);
    // Associate the selection with inserted prefixes so typing continues after
    // a newly-created list/checklist marker instead of before it.
    dispatch(state.update({
      changes: changeSet,
      selection: state.selection.map(changeSet, 1),
      scrollIntoView: true,
    }));
  }
  return true;
}

// ── mountEditor — the primary export ─────────────────────────────────────────

/**
 * mountEditor — mount a CM6 source editor inside parent.
 *
 * Renders inside parent (parent is expected to be a flex column, e.g. .note-detail__body):
 *   1. A formatting toolbar (.cm-toolbar) with Lucide icon-buttons for headings, inline
 *      styles, lists, blocks, and the Reading-view toggle (.cm-toolbar__toggle).
 *   2. A scroll region (.cm-scroll-region; flex:1; overflow-y:auto) that the caller
 *      may prepend meta content and append links/actions to. Inside it:
 *        - .cm-editor-wrapper — the CM6 EditorView host
 *        - .cm-reading-wrapper — sanitized reading view (initially hidden)
 *   3. A stats footer (.cm-footer) with live word/char counts and the save-status
 *      indicator (.cm-toolbar__status — class kept for test compatibility).
 *
 * Autosave: triggered 600 ms after the last doc change (module-internal debounce).
 * onSave is the controller-provided callback; it handles editNote + metadata reconcile
 * WITHOUT re-mounting the editor (caret-safe per §5 of spec).
 *
 * A test seam attaches the handle to parent._cmHandle for controller-level tests.
 */
export function mountEditor(parent: HTMLElement, opts: MountEditorOptions): EditorHandle {
  const { doc, onSave, readOnly = false, onAddAttachment, onImportImage } = opts;

  // ── Internal state ────────────────────────────────────────────────────────
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingSave = false;
  let saveInFlight: Promise<void> | null = null;
  let isReadingView = false;
  let destroyed = false;
  let autosavePaused = false;
  let revokeReadingMedia: (() => void) | null = null;
  let readingHydrationGeneration = 0;
  const pendingImageInsertions: Array<{ anchor: number }> = [];
  const liveImageUrls = new Map<string, string>();
  const liveImagePending = new Map<string, Promise<void>>();
  const liveImageFailed = new Set<string>();
  let liveImageScanQueued = false;
  // Mode-toggle flags (per-mount, default OFF — D-PERSIST)
  let focusOn = false;
  let typewriterOn = false;

  // ── Local DOM helpers ─────────────────────────────────────────────────────
  /** Create a ghost icon button for the formatting toolbar. */
  const mkBtn = (iconName: string, label: string, visibleLabel?: string): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cm-toolbar__btn';
    btn.setAttribute('aria-label', label);
    // The compact toolbar keeps a native title as a supplementary label. Its
    // secondary commands live in the More disclosure rather than an
    // overflowing horizontal strip, so no command relies on clipped chrome.
    btn.title = label;
    const i = document.createElement('i');
    i.setAttribute('data-lucide', iconName);
    i.setAttribute('aria-hidden', 'true');
    btn.appendChild(i);
    if (visibleLabel) {
      btn.classList.add('cm-toolbar__btn--labelled');
      const text = document.createElement('span');
      text.className = 'cm-toolbar__btn-label';
      text.textContent = visibleLabel;
      btn.appendChild(text);
    }
    return btn;
  };

  /** Keep related commands discoverable without changing their behavior. */
  const mkGroup = (label: string, controls: HTMLElement[]): HTMLDivElement => {
    const group = document.createElement('div');
    group.className = 'cm-toolbar__group';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    group.append(...controls);
    return group;
  };

  // ── Toolbar DOM ───────────────────────────────────────────────────────────
  const toolbar = document.createElement('div');
  toolbar.className = 'cm-toolbar';
  toolbar.setAttribute('aria-label', 'Formatting toolbar');
  toolbar.setAttribute('role', 'toolbar');

  // Heading group
  const h1Btn = mkBtn('heading-1', 'Heading 1', 'Heading 1');
  const h2Btn = mkBtn('heading-2', 'Heading 2', 'Heading 2');
  const h3Btn = mkBtn('heading-3', 'Heading 3', 'Heading 3');
  const tableBtn = mkBtn('table-2', 'Insert table', 'Insert table');

  // Inline group
  const boldBtn   = mkBtn('bold',          'Bold');
  const italicBtn = mkBtn('italic',        'Italic');
  const strikeBtn = mkBtn('strikethrough', 'Strikethrough', 'Strikethrough');
  const codeBtn   = mkBtn('code',          'Inline code', 'Inline code');

  // List group
  const bulletBtn    = mkBtn('list',         'Bulleted list');
  const numberedBtn  = mkBtn('list-ordered', 'Numbered list', 'Numbered list');
  const checklistBtn = mkBtn('list-todo',    'Checklist');

  // Block group
  const quoteBtn   = mkBtn('quote', 'Blockquote', 'Blockquote');
  const dividerBtn = mkBtn('minus', 'Divider', 'Divider');
  const linkFmtBtn = mkBtn('link',  'Insert link');
  const openSelectedLinkBtn = mkBtn('link', 'Open selected link', 'Open link');
  openSelectedLinkBtn.disabled = true;
  const attachmentBtn = mkBtn('paperclip', 'Add image or attachment', 'Attach');
  attachmentBtn.dataset.tooltip = 'Add Attachment';

  // Writing options live in one quiet footer popover, leaving formatting focused.
  const focusBtn = mkBtn('focus', 'Focus mode', 'Focus');
  focusBtn.setAttribute('aria-pressed', 'false');
  const typewriterBtn = mkBtn('align-center-vertical', 'Typewriter scrolling', 'Typewriter');
  typewriterBtn.setAttribute('aria-pressed', 'false');

  const makeFooterTrigger = (iconName: string, label: string): DocumentFragment => {
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', iconName);
    icon.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'cm-footer__tool-label';
    text.textContent = label;
    const fragment = document.createDocumentFragment();
    fragment.append(icon, text);
    return fragment;
  };

  const outlineMenu = document.createElement('details');
  outlineMenu.className = 'cm-footer__menu cm-footer__menu--outline';
  const outlineBtn = document.createElement('summary');
  outlineBtn.append(makeFooterTrigger('list', 'Outline'));
  outlineBtn.setAttribute('aria-label', 'Document outline');
  outlineBtn.title = 'Document outline';
  const outline = document.createElement('nav');
  outline.className = 'cm-outline';
  outline.setAttribute('aria-label', 'Document outline');
  outlineMenu.append(outlineBtn, outline);

  const appearance = document.createElement('details');
  appearance.className = 'cm-footer__menu cm-footer__menu--writing';
  const appearanceSummary = document.createElement('summary');
  appearanceSummary.append(makeFooterTrigger('sliders-horizontal', 'Writing'));
  appearanceSummary.setAttribute('aria-label', 'Writing settings');
  appearanceSummary.title = 'Writing settings';
  const appearancePanel = document.createElement('div');
  appearancePanel.className = 'cm-footer__menu-panel';
  const appearanceLabel = document.createElement('span');
  appearanceLabel.className = 'cm-footer__menu-label';
  appearanceLabel.textContent = 'Typeface';
  const serifChoice = document.createElement('button');
  serifChoice.type = 'button'; serifChoice.textContent = 'Serif';
  const sansChoice = document.createElement('button');
  sansChoice.type = 'button'; sansChoice.textContent = 'Sans serif';
  const widthLabel = document.createElement('span');
  widthLabel.className = 'cm-footer__menu-label';
  widthLabel.textContent = 'Line width';
  const comfortableWidth = document.createElement('button');
  comfortableWidth.type = 'button'; comfortableWidth.textContent = 'Comfortable';
  const wideWidth = document.createElement('button');
  wideWidth.type = 'button'; wideWidth.textContent = 'Wide';
  const modesLabel = document.createElement('span');
  modesLabel.className = 'cm-footer__menu-label';
  modesLabel.textContent = 'Writing modes';
  appearancePanel.append(appearanceLabel, serifChoice, sansChoice, widthLabel, comfortableWidth, wideWidth, modesLabel, focusBtn, typewriterBtn);
  appearance.append(appearanceSummary, appearancePanel);

  // Reading-view toggle (right-aligned; class preserved for test compat)
  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'cm-toolbar__toggle';
  toggleBtn.textContent = 'Read';
  toggleBtn.setAttribute('aria-label', 'Switch to reading mode');
  toggleBtn.title = 'Switch to reading mode';

  const primary = document.createElement('div');
  primary.className = 'cm-toolbar__primary';
  primary.setAttribute('role', 'group');
  primary.setAttribute('aria-label', 'Common formatting');
  primary.append(boldBtn, italicBtn, bulletBtn, checklistBtn, linkFmtBtn);

  const more = document.createElement('details');
  more.className = 'cm-toolbar__more';
  const moreSummary = document.createElement('summary');
  moreSummary.className = 'cm-toolbar__more-trigger';
  const moreIcon = createLucideElement(Ellipsis, { 'aria-hidden': 'true', 'stroke-width': '1.9' });
  moreSummary.append(moreIcon);
  moreSummary.setAttribute('aria-label', 'More formatting options');
  moreSummary.title = 'More formatting options';
  const morePanel = document.createElement('div');
  morePanel.className = 'cm-toolbar__more-panel';
  morePanel.append(
    mkGroup('Structure', [h1Btn, h2Btn, h3Btn, tableBtn]),
    mkGroup('Inline formatting', [strikeBtn, codeBtn]),
    mkGroup('Lists', [numberedBtn]),
    mkGroup('Blocks', [quoteBtn, dividerBtn, openSelectedLinkBtn]),
    mkGroup('Media', [attachmentBtn]),
  );
  more.append(moreSummary, morePanel);
  more.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !more.open) return;
    event.preventDefault();
    more.open = false;
    moreSummary.focus();
  });

  const taskBtn = mkBtn('list-todo', 'Create task from selection', 'Create task');
  taskBtn.disabled = true;
  taskBtn.title = 'Select note text to create a linked task';
  taskBtn.addEventListener('click', () => {
    const selected = view.state.selection.main;
    const excerpt = view.state.sliceDoc(selected.from, selected.to);
    if (excerpt.trim()) opts.onCreateTask?.(excerpt);
  });
  toolbar.append(primary, more);
  if (opts.onCreateTask) toolbar.append(taskBtn);
  toolbar.append(toggleBtn);

  // Keep the writing tools as one predictable keyboard stop. Arrow navigation
  // is limited to the visible top-level controls. The More panel remains a
  // normal disclosure so its commands retain their native button semantics.
  const toolbarControls: HTMLElement[] = [boldBtn, italicBtn, bulletBtn, checklistBtn, linkFmtBtn, moreSummary];
  if (opts.onCreateTask) toolbarControls.push(taskBtn);
  toolbarControls.push(toggleBtn);
  const isToolbarControlAvailable = (control: HTMLElement): boolean =>
    !control.matches(':disabled, [aria-disabled="true"]') && !control.closest('[inert]');
  const setToolbarActive = (active: HTMLElement): void => {
    const target = isToolbarControlAvailable(active)
      ? active
      : toolbarControls.find(isToolbarControlAvailable) ?? null;
    for (const control of toolbarControls) control.tabIndex = control === target ? 0 : -1;
  };
  const updateTaskAvailability = (): void => {
    if (!opts.onCreateTask) return;
    const selected = view.state.selection.main;
    taskBtn.disabled = readOnly || isReadingView || !view.state.sliceDoc(selected.from, selected.to).trim();
  };
  const setWritingControlsAvailable = (available: boolean): void => {
    toolbar.classList.toggle('is-reading', !available);
    for (const control of toolbarControls) {
      if (control === toggleBtn) continue;
      if (control instanceof HTMLButtonElement) control.disabled = !available;
    }
    more.toggleAttribute('inert', !available);
    moreSummary.setAttribute('aria-disabled', String(!available));
    if (!available && more.open) more.open = false;
    if (available) updateTaskAvailability();
    setToolbarActive(available ? boldBtn : toggleBtn);
  };
  setToolbarActive(boldBtn);
  toolbar.addEventListener('focusin', (event) => {
    const control = event.target instanceof HTMLElement ? event.target : null;
    if (control && toolbarControls.includes(control)) setToolbarActive(control);
  });
  toolbar.addEventListener('keydown', (event) => {
    const current = event.target instanceof HTMLElement ? event.target : null;
    const currentIndex = current ? toolbarControls.indexOf(current) : -1;
    if (currentIndex < 0) return;
    if (event.key === 'ArrowDown' && current === moreSummary && isToolbarControlAvailable(moreSummary)) {
      event.preventDefault();
      more.open = true;
      morePanel.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
      return;
    }
    const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (offset === 0 && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const availableControls = toolbarControls.filter(isToolbarControlAvailable);
    if (availableControls.length === 0) return;
    let nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? availableControls.length - 1 : availableControls.indexOf(current!);
    if (offset) {
      nextIndex = (nextIndex + offset + availableControls.length) % availableControls.length;
    }
    const next = availableControls[nextIndex];
    if (next) {
      setToolbarActive(next);
      next.focus();
    }
  });
  // Pointer activation must not steal the editor's selection before the command
  // reads it. Keyboard focus remains available through the roving toolbar.
  toolbar.addEventListener('mousedown', (event) => {
    if ((event.target as Element | null)?.closest('button')) event.preventDefault();
  });

  // ── Scroll region (flex:1; overflow-y:auto) — callers prepend/append into this ─
  const scrollRegion = document.createElement('div');
  scrollRegion.className = 'cm-scroll-region';

  // ── Editor wrapper ────────────────────────────────────────────────────────
  const editorWrapper = document.createElement('div');
  editorWrapper.className = 'cm-editor-wrapper';

  // ── Reading wrapper ───────────────────────────────────────────────────────
  const readingWrapper = document.createElement('div');
  readingWrapper.className = 'cm-reading-wrapper';
  applyNotesContentContract(readingWrapper, 'read');
  readingWrapper.setAttribute('role', 'region');
  readingWrapper.setAttribute('aria-label', 'Reading view');
  readingWrapper.style.display = 'none';

  scrollRegion.appendChild(editorWrapper);
  scrollRegion.appendChild(readingWrapper);

  // ── Stats footer ──────────────────────────────────────────────────────────
  const footer = document.createElement('div');
  footer.className = 'cm-footer';

  const footerStatsEl = document.createElement('details');
  footerStatsEl.className = 'cm-footer__stats';
  const footerStatsSummary = document.createElement('summary');
  footerStatsSummary.setAttribute('aria-label', 'Document statistics');
  footerStatsSummary.title = 'Document statistics';
  const footerStatsText = document.createElement('span');
  footerStatsText.className = 'cm-footer__stats-label';
  const footerStatsChevron = document.createElement('span');
  footerStatsChevron.className = 'jin-chevron jin-chevron--disclosure';
  footerStatsChevron.dataset.direction = 'down';
  footerStatsChevron.setAttribute('aria-hidden', 'true');
  footerStatsSummary.append(footerStatsText, footerStatsChevron);
  const footerStatsPanel = document.createElement('div');
  footerStatsPanel.className = 'cm-footer__stats-panel';
  const footerCharCountEl = document.createElement('span');
  footerCharCountEl.className = 'cm-footer__char-count';
  const footerReadTimeEl = document.createElement('span');
  footerReadTimeEl.className = 'cm-footer__read-time';
  footerStatsPanel.append(footerCharCountEl, footerReadTimeEl);
  footerStatsEl.append(footerStatsSummary, footerStatsPanel);

  const footerRight = document.createElement('div');
  footerRight.className = 'cm-footer__right';

  const footerTools = document.createElement('div');
  footerTools.className = 'cm-footer__tools';
  footerTools.append(outlineMenu, appearance);

  // Save status — class .cm-toolbar__status PRESERVED for test compat
  const statusEl = document.createElement('span');
  statusEl.className = 'cm-toolbar__status jin-status-message';
  statusEl.setAttribute('aria-live', 'polite');
  statusEl.setAttribute('aria-atomic', 'true');

  // Keeping save state before the tools preserves their right-edge position as
  // status copy changes from saving to error recovery.
  footerRight.append(statusEl, footerTools);
  footer.appendChild(footerStatsEl);
  footer.appendChild(footerRight);

  // ── Assemble into parent ──────────────────────────────────────────────────
  parent.appendChild(toolbar);
  parent.appendChild(scrollRegion);
  parent.appendChild(footer);
  initIcons(parent);

  // ── Internal save wrapper (manages status indicator text) ─────────────────
  const setSaveStatus = (state: 'saving' | 'saved' | 'failed' | 'paused', text: string): void => {
    statusEl.dataset.saveState = state;
    statusEl.dataset.state = state;
    statusEl.textContent = text;
  };

  const callOnSave = async (docText: string): Promise<void> => {
    setSaveStatus('saving', 'Saving…');
    try {
      await onSave(docText);
      setSaveStatus('saved', 'Saved');
    } catch (err) {
      setSaveStatus(
        autosavePaused ? 'paused' : 'failed',
        autosavePaused ? 'Saving paused — resolve conflict' : 'Save failed',
      );
      throw err;
    }
  };

  const drainSaves = (): Promise<void> => {
    if (saveInFlight) return saveInFlight;
    saveInFlight = (async () => {
      while (pendingSave && !destroyed && !autosavePaused) {
        pendingSave = false;
        try {
          await callOnSave(view.state.doc.toString());
        } catch (err) {
          // Keep the current document pending for an explicit retry after the
          // caller resolves the error or conflict.
          pendingSave = true;
          throw err;
        }
      }
    })();
    return saveInFlight.finally(() => {
      saveInFlight = null;
    });
  };

  // ── Debounce logic ────────────────────────────────────────────────────────
  const scheduleSave = (): void => {
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (pendingSave && !destroyed && !autosavePaused) {
        void drainSaves().catch(() => {});
      }
    }, 600);
  };

  // ── Stats recompute (late-binding: reassigned after view is created) ───────
  // Initially a no-op; replaced with the real implementation once `view` exists.
  let recomputeStats: () => void = () => {};
  let refreshOutline: () => void = () => {};

  // ── Compartments (live-preview fast-follow: reconfigure without format change) ─
  const languageCompartment = new Compartment();
  const highlightCompartment = new Compartment();
  const keymapCompartment = new Compartment();
  const themeCompartment = new Compartment();
  const livePreviewCompartment = new Compartment();
  // Cozy-extras compartments (default OFF; reconfigure on toggle — D-COMPARTMENT)
  const focusCompartment = new Compartment();
  const typewriterCompartment = new Compartment();
  let queueImportedImages: (files: File[], position: number) => void = () => {};

  const updateImageLayout = (from: number, changes: { size?: 'small' | 'medium' | 'large'; align?: 'left' | 'right' | 'block' }): boolean => {
    const line = view.state.doc.lineAt(from);
    const image = parseManagedImageSource(line.text);
    if (!image) return false;
    const insert = formatManagedImageSource(image, { size: changes.size ?? image.size, align: changes.align ?? image.align });
    view.dispatch({ changes: { from: line.from, to: line.to, insert }, scrollIntoView: true });
    const controlSelector = changes.size
      ? `[data-cm-image-control="size"][data-image-size="${changes.size}"]`
      : `[data-cm-image-control="align"][data-image-align="${changes.align}"]`;
    queueMicrotask(() => {
      const widget = view.dom.querySelector<HTMLElement>(`.cm-managed-image-placeholder[data-cm-image-focus="${line.from}"]`);
      const control = widget?.querySelector<HTMLButtonElement>(controlSelector);
      const disclosure = control?.closest<HTMLDetailsElement>('.cm-managed-image-controls');
      if (disclosure) disclosure.open = true;
      control?.focus();
    });
    return true;
  };

  const continueBelowImage = (from: number): boolean => {
    const line = view.state.doc.lineAt(from);
    if (!parseManagedImageSource(line.text)) return false;
    const insert = line.to === view.state.doc.length ? '\n\n' : '\n';
    view.dispatch({ changes: { from: line.to, to: line.to, insert }, selection: { anchor: line.to + insert.length }, scrollIntoView: true });
    view.focus();
    return true;
  };

  const editImageSource = (from: number): boolean => {
    const line = view.state.doc.lineAt(from);
    if (!parseManagedImageSource(line.text)) return false;
    view.dispatch({ selection: { anchor: line.from }, effects: revealManagedImageSource.of(line.from), scrollIntoView: true });
    view.focus();
    return true;
  };

  const handleImageControl = (target: EventTarget | null): boolean => {
    const control = target instanceof Element ? target.closest<HTMLButtonElement>('[data-cm-image-control]') : null;
    const widget = control?.closest<HTMLElement>('.cm-managed-image-placeholder[data-cm-image-focus]');
    if (!control || !widget) return false;
    const from = Number(widget.dataset.cmImageFocus);
    if (!Number.isFinite(from)) return false;
    if (control.dataset.cmImageControl === 'size') return updateImageLayout(from, { size: control.dataset.imageSize as 'small' | 'medium' | 'large' });
    if (control.dataset.cmImageControl === 'align') return updateImageLayout(from, { align: control.dataset.imageAlign as 'left' | 'right' | 'block' });
    if (control.dataset.cmImageControl === 'below') return continueBelowImage(from);
    return editImageSource(from);
  };
  const handleEmbedControl = (target: EventTarget | null): boolean => {
    const control = target instanceof Element ? target.closest<HTMLButtonElement>('[data-cm-embed-control]') : null;
    const wrap = control?.closest<HTMLElement>('.cm-source-embed-widget[data-cm-embed-focus]');
    if (!control || !wrap) return false;
    const from = Number(wrap.dataset.cmEmbedFocus);
    if (!Number.isFinite(from)) return false;
    const line = view.state.doc.lineAt(from);
    const source = parseEmbedSource(line.text, typeof window === 'undefined' ? '' : window.location.origin);
    if (!source) return false;
    const size = control.dataset.cmEmbedControl === 'size' ? control.dataset.embedSize as 'small' | 'medium' | 'large' : source.presentation.size;
    const align = control.dataset.cmEmbedControl === 'align' ? control.dataset.embedAlign as 'left' | 'right' | 'block' : source.presentation.align;
    const insert = formatEmbedSource(source, { size, align });
    view.dispatch({ changes: { from: line.from, to: line.to, insert }, scrollIntoView: true });
    return true;
  };
  const updateEmbedTitle = (from: number, title: string): boolean => {
    const line = view.state.doc.lineAt(from);
    const source = parseEmbedSource(line.text, typeof window === 'undefined' ? '' : window.location.origin);
    if (!source || !title.trim()) return false;
    const insert = formatEmbedSource(source, { size: source.presentation.size, align: source.presentation.align }, { label: title.trim(), customTitle: true, preserveLayout: true });
    view.dispatch({ changes: { from: line.from, to: line.to, insert }, scrollIntoView: true, annotations: isolateHistory.of('full') });
    return true;
  };
  const editEmbedSource = (target: EventTarget | null): boolean => {
    const edit = target instanceof Element ? target.closest<HTMLElement>('[data-cm-embed-edit]') : null;
    if (!edit) return false;
    const from = Number(edit.dataset.cmEmbedEdit);
    if (!Number.isFinite(from) || !parseEmbedSource(view.state.doc.lineAt(from).text, typeof window === 'undefined' ? '' : window.location.origin)) return false;
    view.dispatch({ selection: { anchor: from }, effects: revealSourceEmbedSource.of(from), scrollIntoView: true });
    view.focus();
    return true;
  };
  const toggleInlineLinkCard = (from: number): boolean => {
    if (readOnly) return false;
    return toggleLinkCard(view, from);
  };

  // ── Jin note keymaps (must precede defaultKeymap so jin keys win) ─────────
  const jinNoteKeys = [
    // Tab / Shift-Tab: indent / outdent (consumes Tab → focus stays in editor)
    { key: 'Tab', run: indentMore, shift: indentLess },
    // Enter: continue list marker / blockquote; exit on empty list item
    { key: 'Enter', run: insertNewlineContinueMarkup },
    // Backspace: delete markup character (e.g. empty list marker on Backspace)
    { key: 'Backspace', run: deleteMarkupBackward },
    // Mod+B: toggle bold (**word**)
    { key: 'Mod-b', run: toggleInlineWrap('**') },
    // Mod+I: toggle italic (*word*)
    { key: 'Mod-i', run: toggleInlineWrap('*') },
    // Mod+K: insert link ([label](url))
    { key: 'Mod-k', run: toggleLink },
    // Mod+1..6: ATX heading levels (set / toggle off)
    { key: 'Mod-1', run: setHeading(1) },
    { key: 'Mod-2', run: setHeading(2) },
    { key: 'Mod-3', run: setHeading(3) },
    { key: 'Mod-4', run: setHeading(4) },
    { key: 'Mod-5', run: setHeading(5) },
    { key: 'Mod-6', run: setHeading(6) },
  ];

  // ── EditorView construction ───────────────────────────────────────────────
  const view = new EditorView({
    parent: editorWrapper,
    state: EditorState.create({
      doc,
      extensions: [
        // Language + indent unit (compartmented for live-preview fast-follow)
        languageCompartment.of([
          markdown({ base: markdownLanguage, codeLanguages: NOTE_CODE_LANGUAGES }),
          indentUnit.of('  '),
        ]),
        // Keep structured Markdown discoverable without adding another toolbar row.
        ...(!readOnly ? [
          autocompletion({
            override: [noteSlashCompletions],
            activateOnTypingDelay: 0,
            interactionDelay: 0,
            defaultKeymap: false,
            icons: false,
            tooltipClass: () => 'notes-slash-menu',
          }),
          // Completion acceptance must win over the Markdown Enter continuation key.
          slashCommandDismissal,
          Prec.highest(keymap.of([
            {
              key: 'Escape',
              run(view) {
                if (completionStatus(view.state) !== 'active') return false;
                view.dispatch({ effects: dismissSlashCommands.of(true) });
                return false;
              },
            },
            ...completionKeymap,
          ])),
        ] : []),
        // Syntax highlighting (compartmented)
        highlightCompartment.of(syntaxHighlighting(jinHighlightStyle)),
        // Live-preview: hide/reveal markdown markers on inactive lines (default-on)
        livePreviewCompartment.of(jinLivePreview(!readOnly)),
        jinTablePreview(),
        jinManagedImagePreview(!readOnly),
        jinSourceEmbedPreview(!readOnly),
        // Fenced-code background: tint code-block lines so code stands out from prose
        jinCodeBlockBackground(),
        // Task-checkbox click handler: toggle [ ]/[x] on .cm-task-glyph mousedown
        taskCheckboxClickHandler,
        // Focus mode: dim non-active lines (default-off; opt-in toggle — COZY-1)
        focusCompartment.of([]),
        // Typewriter scrolling: center active line (default-off; opt-in toggle — COZY-2)
        typewriterCompartment.of([]),
        // Theme (compartmented)
        themeCompartment.of(jinEditorTheme),
        // History (undo/redo)
        history(),
        // Smart bracket / quote pairs (wrap selection on open, skip close, delete pair)
        closeBrackets(),
        // Soft line wrapping so long lines don't overflow
        EditorView.lineWrapping,
        // The title is a separate field, so give the editing surface its own stable name.
        EditorView.contentAttributes.of({
          'aria-label': 'Note body',
          class: NOTES_CONTENT_ROOT_CLASS,
          'data-jin-notes-content-version': NOTES_CONTENT_VERSION,
          'data-jin-notes-content-mode': 'edit',
        }),
        // Empty-doc placeholder
        placeholderExt('Start writing… Type / for blocks.'),
        // Read-only guard
        ...(readOnly ? [EditorState.readOnly.of(true)] : []),
        // Keymap: jin keys FIRST so they override defaults
        keymapCompartment.of(
          keymap.of([
            ...jinNoteKeys,
            ...closeBracketsKeymap,
            ...historyKeymap,
            ...defaultKeymap,
          ])
        ),
        // Doc-change listener → schedule debounced save + update footer stats
        EditorView.updateListener.of((update: ViewUpdate) => {
          if (update.docChanged) {
            for (const pending of pendingImageInsertions) {
              pending.anchor = update.changes.mapPos(pending.anchor, 1);
            }
          }
          if (update.docChanged || update.selectionSet) {
            updateTaskAvailability();
            openSelectedLinkBtn.disabled = !normalizeExternalUrl(linkAtPosition(update.state, update.state.selection.main.head) ?? '');
          }
          if (update.docChanged || update.selectionSet || update.viewportChanged) scheduleLiveImageHydration();
          if (update.docChanged && !readOnly) {
            if (autosavePaused) {
              setSaveStatus('paused', 'Saving paused — resolve conflict');
            } else {
              pendingSave = true;
              setSaveStatus('saving', 'Saving…');
              scheduleSave();
            }
            recomputeStats();
            refreshOutline();
          }
        }),
        // Blur → flush (caret-safe; no re-render)
        EditorView.domEventHandlers({
          paste: (event, view) => {
            if (readOnly) return false;
            const images = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'));
            if (images.length && onImportImage) {
              event.preventDefault();
              queueImportedImages(images, view.state.selection.main.from);
              return true;
            }
            const replacement = composedLinkPaste(view.state, event.clipboardData?.getData('text/plain') ?? '');
            if (!replacement) return false;
            event.preventDefault();
            view.dispatch({
              changes: replacement,
              selection: { anchor: replacement.from + replacement.insert.length },
              scrollIntoView: true,
              annotations: Transaction.userEvent.of('input.paste'),
            });
            return true;
          },
          drop: (event, view) => {
            if (readOnly) return false;
            const images = Array.from(event.dataTransfer?.files ?? []).filter(file => file.type.startsWith('image/'));
            if (!images.length || !onImportImage) return false;
            event.preventDefault();
            let position: number | null = null;
            try {
              position = view.posAtCoords({ x: event.clientX, y: event.clientY });
            } catch {
              // Headless DOMs may not implement the layout APIs CodeMirror
              // uses to resolve the drop point. The current caret is stable.
            }
            position ??= view.state.selection.main.from;
            queueImportedImages(images, position);
            return true;
          },
          mousedown: (event, view) => {
            if ((event.target as HTMLElement).closest?.('[data-cm-image-control]')) {
              event.preventDefault();
              return true;
            }
            if ((event.target as HTMLElement).closest?.('[data-cm-inline-link-control]')) {
              event.preventDefault();
              return true;
            }
            // Card-menu rows are completed by the click handler below. Moving
            // selection on their press would remove the card before click.
            if ((event.target as HTMLElement).closest?.('.cm-note-content-controls__actions [data-cm-link-focus]')) {
              event.preventDefault();
              return true;
            }
            if ((event.target as HTMLElement).closest?.('.cm-managed-image-controls')) return false;
            const linkOpen = (event.target as HTMLElement).closest<HTMLElement>('[data-cm-link-open]');
            if (linkOpen) {
              event.preventDefault();
              const current = linkAtPosition(view.state, Number(linkOpen.dataset.cmLinkFocus ?? '0') + 1);
              confirmExternalLink(current ?? linkOpen.dataset.cmLinkOpen ?? '', linkOpen);
              return true;
            }
            const linkEdit = (event.target as HTMLElement).closest<HTMLElement>('[data-cm-link-focus]');
            if (linkEdit) {
              event.preventDefault();
              const from = Number(linkEdit.dataset.cmLinkFocus);
              const source = Number.isFinite(from) ? linkSourceRange(view.state, from) : null;
              if (source) view.dispatch({ selection: { anchor: source.from, head: source.to }, scrollIntoView: true });
              view.focus();
              return true;
            }
            if ((event.metaKey || event.ctrlKey) && (event.target as HTMLElement).closest('.cm-link-label')) {
              const current = linkAtPosition(view.state, view.posAtDOM(event.target as Node));
              if (current) {
                event.preventDefault();
                confirmExternalLink(current, view.dom);
                return true;
              }
            }
            const preview = (event.target as HTMLElement).closest<HTMLElement>('.cm-table-widget[data-cm-table-focus], .cm-managed-image-placeholder[data-cm-image-focus]');
            if (!preview) return false;
            const from = Number(preview.dataset.cmTableFocus ?? preview.dataset.cmImageFocus);
            if (!Number.isFinite(from)) return false;
            event.preventDefault();
            view.dispatch({ selection: { anchor: from }, scrollIntoView: true });
            view.focus();
            return true;
          },
          click: (event, view) => {
            const target = event.target as HTMLElement;
            if (editEmbedSource(target)) { event.preventDefault(); return true; }
            const inlineCard = target.closest<HTMLElement>('[data-cm-inline-link-control="card"]');
            if (inlineCard) {
              event.preventDefault();
              return toggleInlineLinkCard(Number(inlineCard.dataset.cmLinkFocus));
            }
            const linkOpen = target.closest<HTMLElement>('[data-cm-link-open]');
            if (linkOpen) {
              event.preventDefault();
              const current = linkAtPosition(view.state, Number(linkOpen.dataset.cmLinkFocus ?? '0') + 1);
              confirmExternalLink(current ?? linkOpen.dataset.cmLinkOpen ?? '', linkOpen);
              return true;
            }
            const linkEdit = target.closest<HTMLElement>('[data-cm-link-focus]:not([data-cm-link-open])');
            if (linkEdit) {
              event.preventDefault();
              const from = Number(linkEdit.dataset.cmLinkFocus);
              const source = Number.isFinite(from) ? linkSourceRange(view.state, from) : null;
              if (source) view.dispatch({ selection: { anchor: source.from, head: source.to }, scrollIntoView: true });
              view.focus();
              return true;
            }
            if (handleEmbedControl(event.target)) { event.preventDefault(); return true; }
            if (!handleImageControl(event.target)) return false;
            event.preventDefault();
            return true;
          },
          keydown: (event, view) => {
            if ((event.key === 'Enter' || event.key === ' ') && editEmbedSource(event.target)) {
              event.preventDefault(); return true;
            }
            if ((event.key === 'Enter' || event.key === ' ') && handleImageControl(event.target)) {
              event.preventDefault();
              return true;
            }
            if ((event.target as HTMLElement).closest?.('.cm-managed-image-controls')) return false;
            const linkOpen = (event.target as HTMLElement).closest<HTMLElement>('[data-cm-link-open]');
            if ((event.key === 'Enter' || event.key === ' ') && linkOpen) {
              event.preventDefault();
              const current = linkAtPosition(view.state, Number(linkOpen.dataset.cmLinkFocus ?? '0') + 1);
              confirmExternalLink(current ?? linkOpen.dataset.cmLinkOpen ?? '', linkOpen);
              return true;
            }
            const linkEdit = (event.target as HTMLElement).closest<HTMLElement>('[data-cm-link-focus]:not([data-cm-link-open])');
            if ((event.key === 'Enter' || event.key === ' ') && linkEdit) {
              event.preventDefault();
              const from = Number(linkEdit.dataset.cmLinkFocus);
              const source = Number.isFinite(from) ? linkSourceRange(view.state, from) : null;
              if (source) view.dispatch({ selection: { anchor: source.from, head: source.to }, scrollIntoView: true });
              view.focus();
              return true;
            }
            if (event.key !== 'Enter' && event.key !== ' ') return false;
            const preview = (event.target as HTMLElement).closest<HTMLElement>('.cm-table-widget[data-cm-table-focus], .cm-managed-image-placeholder[data-cm-image-focus]');
            if (!preview) return false;
            const from = Number(preview.dataset.cmTableFocus ?? preview.dataset.cmImageFocus);
            if (!Number.isFinite(from)) return false;
            event.preventDefault();
            view.dispatch({ selection: { anchor: from }, scrollIntoView: true });
            view.focus();
            return true;
          },
          blur: () => {
            if (!destroyed) void handle.flush();
            return false; // don't suppress the event
          },
        }),
      ],
    }),
  });

  const handleEmbedTitle = (event: Event): void => {
    const detail = (event as CustomEvent<{ from?: unknown; title?: unknown }>).detail;
    if (!detail || typeof detail.from !== 'number' || typeof detail.title !== 'string') return;
    updateEmbedTitle(detail.from, detail.title);
  };
  view.dom.addEventListener('jin-embed-title', handleEmbedTitle);

  queueImportedImages = (files, position) => {
    const pending = { anchor: Math.min(position, view.state.doc.length) };
    pendingImageInsertions.push(pending);
    void (async () => {
      try {
        const imported = await Promise.allSettled(files.map(async file => {
          const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
          return onImportImage?.(file.name || 'image', bytes) ?? null;
        }));
        const inserts = imported.flatMap((result, index) => {
          if (result.status === 'fulfilled') return result.value ? [result.value] : [];
          parent.dispatchEvent(new CustomEvent('app:error', {
            detail: {
              code: 2,
              kind: 'usage',
              message: `Could not read ${files[index].name || 'the image'} from the clipboard or drop.`,
              retriable: true,
            },
            bubbles: true,
          }));
          return [];
        });
        if (!inserts.length || destroyed) return;
        const from = Math.min(pending.anchor, view.state.doc.length);
        const insertion = managedImageInsertion(view.state.doc.toString(), from, from, inserts);
        if (!insertion) return;
        view.dispatch({ changes: { from, to: from, insert: insertion.insert }, selection: { anchor: insertion.caret }, scrollIntoView: true, annotations: Transaction.userEvent.of('input.paste') });
      } finally {
        const index = pendingImageInsertions.indexOf(pending);
        if (index >= 0) pendingImageInsertions.splice(index, 1);
      }
    })();
  };

  /** Hydrate only parser-created managed-image widgets via verified local bytes. */
  const scheduleLiveImageHydration = (): void => {
    if (liveImageScanQueued || destroyed) return;
    liveImageScanQueued = true;
    queueMicrotask(() => {
      liveImageScanQueued = false;
      if (destroyed) return;
      const source = view.state.doc.toString();
      for (const [hash, url] of liveImageUrls) {
        if (!source.includes(`jin-asset://sha256/${hash}`)) {
          URL.revokeObjectURL(url);
          liveImageUrls.delete(hash);
        }
      }
      for (const hash of liveImageFailed) if (!source.includes(`jin-asset://sha256/${hash}`)) liveImageFailed.delete(hash);
      const widgets = Array.from(editorWrapper.querySelectorAll<HTMLElement>('.cm-managed-image-placeholder[data-jin-asset-hash]'));
      const visibleHashes = new Set(widgets.map(widget => widget.dataset.jinAssetHash ?? ''));
      for (const widget of widgets) {
        const hash = widget.dataset.jinAssetHash ?? '';
        if (!/^[a-f0-9]{64}$/.test(hash)) continue;
        const cached = liveImageUrls.get(hash);
        if (cached) {
          if (widget.querySelector<HTMLImageElement>('img')?.src === cached) continue;
          const image = document.createElement('img');
          image.className = 'cm-managed-image';
          image.src = cached;
          image.alt = widget.dataset.jinAssetLabel || 'Managed image';
          image.addEventListener('load', () => view.requestMeasure(), { once: true });
          widget.querySelector('.cm-managed-image')?.remove();
          widget.prepend(image);
          continue;
        }
        if (liveImagePending.has(hash) || liveImageFailed.has(hash)) continue;
        const pending = (async () => {
          let resolved = false;
          try {
            const asset = await resolveImageAttachment(hash);
            if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(asset.mime) || !Array.isArray(asset.bytes)) {
              liveImageFailed.add(hash);
              return;
            }
            const url = URL.createObjectURL(new Blob([new Uint8Array(asset.bytes)], { type: asset.mime }));
            if (destroyed || !view.state.doc.toString().includes(`jin-asset://sha256/${hash}`)) {
              URL.revokeObjectURL(url);
              return;
            }
            liveImageUrls.set(hash, url);
            resolved = true;
            // Keep repeated images cheap while bounding unused entries; visible
            // images are pinned so a 25-image note never churns requests.
            while (liveImageUrls.size > 24) {
              const oldest = [...liveImageUrls.keys()].find(candidate => !visibleHashes.has(candidate));
              if (!oldest) break;
              URL.revokeObjectURL(liveImageUrls.get(oldest)!);
              liveImageUrls.delete(oldest);
            }
          } catch { liveImageFailed.add(hash); }
          finally {
            liveImagePending.delete(hash);
            if (resolved && !destroyed) scheduleLiveImageHydration();
          }
        })();
        liveImagePending.set(hash, pending);
      }
    });
  };
  scheduleLiveImageHydration();

  // Link insertion is intentionally explicit: all three choices persist as
  // portable Markdown and never fetch page metadata. The card title sentinel
  // opts into card presentation without changing ordinary standalone links.
  const linkDialog = document.createElement('dialog');
  linkDialog.className = 'notes-link-composer';
  linkDialog.setAttribute('aria-label', 'Insert web link');
  const linkForm = document.createElement('form');
  linkForm.method = 'dialog';
  const linkHeading = document.createElement('h2'); linkHeading.textContent = 'Insert link';
  const formatLabel = document.createElement('label'); formatLabel.textContent = 'Link style';
  const formatSelect = document.createElement('select');
  for (const [value, label] of [['plain', 'Plain URL'], ['inline', 'Inline decorated link'], ['card', 'Link card']] as const) {
    const option = document.createElement('option'); option.value = value; option.textContent = label; formatSelect.appendChild(option);
  }
  formatLabel.appendChild(formatSelect);
  const advanced = document.createElement('details');
  advanced.className = 'notes-link-composer__advanced';
  const advancedSummary = document.createElement('summary'); advancedSummary.textContent = 'More options';
  advanced.append(advancedSummary, formatLabel);
  const urlLabel = document.createElement('label'); urlLabel.textContent = 'Web address';
  const urlInput = document.createElement('input'); urlInput.type = 'url'; urlInput.required = true; urlInput.placeholder = 'https://example.com'; urlLabel.appendChild(urlInput);
  const labelLabel = document.createElement('label'); labelLabel.textContent = 'Label (optional)';
  const labelInput = document.createElement('input'); labelInput.type = 'text'; labelInput.placeholder = 'Optional for a plain URL'; labelLabel.appendChild(labelInput);
  const hint = document.createElement('p'); hint.className = 'notes-link-composer__hint'; hint.textContent = 'Paste a web address. A selected label is kept automatically.';
  const error = document.createElement('p'); error.className = 'notes-link-composer__error'; error.setAttribute('role', 'alert');
  const actions = document.createElement('div'); actions.className = 'form-actions';
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'btn-secondary'; cancel.textContent = 'Cancel';
  const submit = document.createElement('button'); submit.type = 'submit'; submit.className = 'btn-primary jin-control jin-control--primary'; submit.textContent = 'Insert link'; actions.append(cancel, submit);
  linkForm.append(linkHeading, urlLabel, labelLabel, advanced, hint, error, actions);
  linkDialog.appendChild(linkForm); document.body.appendChild(linkDialog);
  let linkSelection: { from: number; to: number; label: string } | null = null;
  let linkDialogTrigger: HTMLElement | null = null;
  linkDialog.addEventListener('close', () => {
    const trigger = linkDialogTrigger;
    linkDialogTrigger = null;
    // Native dialog close restores its previously active element after the
    // `close` event. Wait for that work, then return to the trigger only when
    // focus has not moved again in the meantime.
    queueMicrotask(() => {
      const nativeRestoredFocus = document.activeElement;
      requestAnimationFrame(() => {
        if (!destroyed && trigger?.isConnected && document.activeElement === nativeRestoredFocus) trigger.focus();
      });
    });
  });
  let linkStyleChanged = false;
  const updateLinkFields = (): void => {
    labelInput.required = false;
    hint.textContent = formatSelect.value === 'plain' ? 'Shows the web address.' : formatSelect.value === 'card'
      ? 'Shows a full-width card with your label and address.'
      : 'Shows your label inside the sentence.';
  };
  formatSelect.addEventListener('change', () => { linkStyleChanged = true; updateLinkFields(); });
  cancel.addEventListener('click', () => linkDialog.close());
  linkForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (destroyed) return;
    const selected = linkSelection;
    if (!selected) return;
    let url: URL;
    try { url = new URL(urlInput.value.trim()); } catch { error.textContent = 'Enter a valid http or https address.'; return; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') { error.textContent = 'Only http and https links can be inserted.'; return; }
    const label = (labelInput.value.trim() || selected.label || url.href).replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
    const href = url.href;
    const format = labelInput.value.trim() && !linkStyleChanged ? 'inline' : formatSelect.value;
    const from = Math.min(selected.from, view.state.doc.length);
    const to = Math.min(selected.to, view.state.doc.length);
    let inserted: string;
    if (format === 'plain') {
      inserted = href;
    } else if (format === 'card') {
      const before = view.state.sliceDoc(0, from);
      const after = view.state.sliceDoc(to);
      const prefix = from === 0 || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
      const suffix = to === view.state.doc.length || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
      inserted = `${prefix}[${label}](${href} "jin-card")${suffix}`;
    } else {
      inserted = `[${label}](${href})`;
    }
    view.dispatch({ changes: { from, to, insert: inserted }, selection: { anchor: from + inserted.length }, scrollIntoView: true });
    // A successful insert deliberately returns to the editing position rather
    // than the toolbar control that opened the composer.
    linkDialogTrigger = null;
    linkDialog.close(); view.focus();
  });
  const openLinkComposer = (): void => {
    const selection = view.state.selection.main;
    linkSelection = { from: selection.from, to: selection.to, label: view.state.sliceDoc(selection.from, selection.to) };
    formatSelect.value = linkSelection.label ? 'inline' : 'plain'; urlInput.value = ''; labelInput.value = linkSelection.label; error.textContent = ''; updateLinkFields();
    linkStyleChanged = false;
    linkDialogTrigger = linkFmtBtn;
    linkDialog.showModal(); urlInput.focus();
  };

  // ── Wire toolbar button click handlers (view is now available) ────────────
  const closeMore = (): void => { more.open = false; };
  const keepMoreInViewport = (): void => {
    if (!more.open) return;
    // The disclosure is anchored to a compact toolbar. Translate only as much
    // as needed to keep its real panel inside the viewport; this preserves the
    // trigger relationship without turning the toolbar back into a scroller.
    morePanel.style.transform = '';
    const triggerRect = moreSummary.getBoundingClientRect();
    const mobileTabbar = document.querySelector<HTMLElement>('.jin-mobile-tabbar');
    const tabbarRect = mobileTabbar?.getBoundingClientRect();
    // On phones, the fixed tab bar is the real lower edge of the writing
    // surface. Cap the panel above it so focus scrolls the disclosure itself,
    // never the toolbar beneath the app chrome.
    const lowerEdge = tabbarRect && tabbarRect.height > 0 ? tabbarRect.top : window.innerHeight;
    const inset = 8;
    const panelGap = 4;
    const panelBottom = Math.max(triggerRect.bottom + 96, lowerEdge - inset);
    // Keep the trigger visible and give the disclosure the actual space below
    // it. Its own vertical scroll retains every secondary command at AX sizes.
    morePanel.style.maxBlockSize = `${Math.max(96, panelBottom - triggerRect.bottom - panelGap)}px`;
    requestAnimationFrame(() => {
      if (!more.open || destroyed) return;
      const rect = morePanel.getBoundingClientRect();
      const shiftX = rect.left < inset
        ? inset - rect.left
        : rect.right > window.innerWidth - inset
          ? window.innerWidth - inset - rect.right
          : 0;
      const shiftY = rect.top < inset
        ? inset - rect.top
        : rect.bottom > panelBottom
          ? panelBottom - rect.bottom
          : 0;
      morePanel.style.transform = shiftX === 0 && shiftY === 0 ? '' : `translate(${shiftX}px, ${shiftY}px)`;
    });
  };
  const dismissMore = (event: PointerEvent): void => {
    if (more.open && event.target instanceof Node && !more.contains(event.target)) closeMore();
  };
  more.addEventListener('toggle', keepMoreInViewport);
  document.addEventListener('pointerdown', dismissMore);
  window.addEventListener('resize', keepMoreInViewport);
  h1Btn.addEventListener('click', () => { setHeading(1)(view); closeMore(); });
  h2Btn.addEventListener('click', () => { setHeading(2)(view); closeMore(); });
  h3Btn.addEventListener('click', () => { setHeading(3)(view); closeMore(); });
  tableBtn.addEventListener('click', () => { insertTable(view); closeMore(); });
  boldBtn.addEventListener('click',   () => { toggleInlineWrap('**')(view); });
  italicBtn.addEventListener('click', () => { toggleInlineWrap('*')(view); });
  strikeBtn.addEventListener('click', () => { toggleInlineWrap('~~')(view); closeMore(); });
  codeBtn.addEventListener('click',   () => { toggleInlineWrap('`')(view); closeMore(); });
  bulletBtn.addEventListener('click',    () => { toggleLinePrefix(view, '- '); });
  numberedBtn.addEventListener('click',  () => { toggleLinePrefix(view, '1. '); closeMore(); });
  checklistBtn.addEventListener('click', () => { toggleLinePrefix(view, '- [ ] '); });
  quoteBtn.addEventListener('click',   () => { toggleLinePrefix(view, '> '); closeMore(); });
  dividerBtn.addEventListener('click', () => {
    const selection = view.state.selection.main;
    const line = view.state.doc.lineAt(selection.head);
    const from = selection.empty ? selection.head : selection.from;
    const to = selection.empty ? selection.head : selection.to;
    const prefix = selection.empty && from > line.from ? '\n\n' : from > 0 && view.state.sliceDoc(from - 1, from) !== '\n' ? '\n\n' : '';
    const suffix = selection.empty && to < line.to ? '\n\n' : to < view.state.doc.length && view.state.sliceDoc(to, to + 1) !== '\n' ? '\n\n' : '';
    const insert = `${prefix}***${suffix}`;
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true });
    closeMore();
  });
  linkFmtBtn.addEventListener('click', openLinkComposer);
  openSelectedLinkBtn.addEventListener('click', () => {
    const href = linkAtPosition(view.state, view.state.selection.main.head);
    if (href) confirmExternalLink(href, openSelectedLinkBtn);
    closeMore();
  });
  attachmentBtn.addEventListener('click', () => { onAddAttachment?.(); closeMore(); });

  const preferences = loadWritingPreferences();
  const setFocusMode = (enabled: boolean): void => {
    focusOn = enabled;
    view.dispatch({ effects: focusCompartment.reconfigure(focusOn ? jinFocusMode() : []) });
    focusBtn.setAttribute('aria-pressed', String(focusOn));
  };

  const setTypewriterMode = (enabled: boolean): void => {
    typewriterOn = enabled;
    view.dispatch({
      effects: typewriterCompartment.reconfigure(
        typewriterOn
          ? [typewriterExtender(), EditorView.contentAttributes.of({ class: 'cm-typewriter' })]
          : [],
      ),
    });
    typewriterBtn.setAttribute('aria-pressed', String(typewriterOn));
  };

  const updateWritingPreferences = (next: Partial<WritingPreferences>): void => {
    Object.assign(preferences, next);
    parent.dataset.writingAppearance = preferences.typeface;
    parent.dataset.writingWidth = preferences.width;
    serifChoice.setAttribute('aria-pressed', String(preferences.typeface === 'serif'));
    sansChoice.setAttribute('aria-pressed', String(preferences.typeface === 'sans'));
    comfortableWidth.setAttribute('aria-pressed', String(preferences.width === 'comfortable'));
    wideWidth.setAttribute('aria-pressed', String(preferences.width === 'wide'));
    setFocusMode(preferences.focus);
    setTypewriterMode(preferences.typewriter);
    saveWritingPreferences(preferences);
  };
  updateWritingPreferences(preferences);
  serifChoice.addEventListener('click', () => updateWritingPreferences({ typeface: 'serif' }));
  sansChoice.addEventListener('click', () => updateWritingPreferences({ typeface: 'sans' }));
  comfortableWidth.addEventListener('click', () => updateWritingPreferences({ width: 'comfortable' }));
  wideWidth.addEventListener('click', () => updateWritingPreferences({ width: 'wide' }));
  focusBtn.addEventListener('click', () => updateWritingPreferences({ focus: !preferences.focus }));
  typewriterBtn.addEventListener('click', () => updateWritingPreferences({ typewriter: !preferences.typewriter }));

  // ── Real stats implementation (view is now available; replaces the no-op) ──
  recomputeStats = (): void => {
    const text = view.state.doc.toString();
    const words = text.trim() === '' ? 0 : text.trim().split(/\s+/).length;
    const chars = view.state.doc.length;
    footerStatsText.textContent = `${words} ${words === 1 ? 'word' : 'words'}`;
    footerStatsSummary.setAttribute('aria-label', `Document statistics, ${words} ${words === 1 ? 'word' : 'words'}`);
    footerCharCountEl.textContent = `${chars} ${chars === 1 ? 'char' : 'chars'}`;
    footerReadTimeEl.textContent = `~${Math.max(1, Math.round(words / 200))} min read`;
  };

  // Initial stats paint (after view is built with the initial doc)
  recomputeStats();

  const closeFooterMenu = (menu: HTMLDetailsElement, trigger: HTMLElement, restoreFocus = false): void => {
    menu.open = false;
    if (restoreFocus) trigger.focus();
  };
  const jumpToOutlineItem = (item: NoteOutlineItem, index: number): void => {
    if (isReadingView) {
      const heading = readingWrapper.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')[index];
      if (heading) {
        heading.tabIndex = -1;
        heading.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        heading.focus({ preventScroll: true });
      }
      return;
    }
    view.dispatch({ selection: { anchor: item.position }, scrollIntoView: true });
    view.focus();
  };

  refreshOutline = (): void => {
    if (!outlineMenu.open) return;
    const items = noteOutline(view.state.doc.toString());
    outline.replaceChildren();
    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'cm-outline__empty';
      empty.textContent = 'Add a heading to see it here.';
      outline.appendChild(empty);
      return;
    }
    const list = document.createElement('ol');
    list.className = 'cm-outline__list';
    items.forEach((item, index) => {
      const entry = document.createElement('li');
      entry.className = 'cm-outline__item';
      entry.style.setProperty('--outline-depth', String(Math.max(0, item.level - 1)));
      const button = document.createElement('button');
      button.type = 'button';
      const label = item.text || 'Untitled heading';
      button.textContent = label;
      button.title = label;
      button.addEventListener('click', () => {
        closeFooterMenu(outlineMenu, outlineBtn);
        jumpToOutlineItem(item, index);
      });
      entry.appendChild(button);
      list.appendChild(entry);
    });
    outline.appendChild(list);
  };
  outlineMenu.addEventListener('toggle', () => {
    if (outlineMenu.open) { appearance.open = false; footerStatsEl.open = false; refreshOutline(); }
  });
  appearance.addEventListener('toggle', () => { if (appearance.open) { outlineMenu.open = false; footerStatsEl.open = false; } });
  footerStatsEl.addEventListener('toggle', () => { if (footerStatsEl.open) { outlineMenu.open = false; appearance.open = false; } });
  for (const [menu, trigger] of [[outlineMenu, outlineBtn], [appearance, appearanceSummary], [footerStatsEl, footerStatsSummary]] as const) {
    menu.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && menu.open) { event.preventDefault(); closeFooterMenu(menu, trigger, true); }
    });
  }
  const dismissFooterMenus = (event: PointerEvent): void => {
    if (!(event.target instanceof Node)) return;
    if (outlineMenu.open && !outlineMenu.contains(event.target)) outlineMenu.open = false;
    if (appearance.open && !appearance.contains(event.target)) appearance.open = false;
    if (footerStatsEl.open && !footerStatsEl.contains(event.target)) footerStatsEl.open = false;
  };
  document.addEventListener('pointerdown', dismissFooterMenus);

  // ── Reading-view toggle handler (S2) ──────────────────────────────────────
  // Toggles between the CM6 editor surface and a read-only rendered view.
  // Flushes unsaved edits BEFORE rendering the reading view so no edit is lost.
  toggleBtn.addEventListener('click', () => {
    void (async () => {
      if (!isReadingView) {
        // → reading view: flush first, then render via chokepoint
        await handle.flush();
        isReadingView = true;
        editorWrapper.style.display = 'none';
        readingWrapper.style.display = '';
        // Render via renderMarkdownFragment — NEVER innerHTML of raw markdown
        revokeReadingMedia?.();
        revokeReadingMedia = null;
        const generation = ++readingHydrationGeneration;
        readingWrapper.replaceChildren(renderMarkdownFragment(view.state.doc.toString()));
        void hydrateManagedImages(readingWrapper, resolveImageAttachment).then((revoke) => {
          if (generation === readingHydrationGeneration && isReadingView && !destroyed && readingWrapper.isConnected) revokeReadingMedia = revoke;
          else revoke();
        });
        // Hydrate Lucide <i data-lucide> icons added by codeChrome decorateCodeBlocks
        initIcons();
        toggleBtn.textContent = 'Edit';
        toggleBtn.setAttribute('aria-label', 'Switch to edit mode');
        toggleBtn.title = 'Switch to edit mode';
        setWritingControlsAvailable(false);
        focusBtn.hidden = true;
        typewriterBtn.hidden = true;
      } else {
        // → edit view: restore CM6 surface
        isReadingView = false;
        editorWrapper.style.display = '';
        readingWrapper.style.display = 'none';
        readingWrapper.replaceChildren(); // clear reading view DOM
        readingHydrationGeneration += 1;
        revokeReadingMedia?.();
        revokeReadingMedia = null;
        toggleBtn.textContent = 'Read';
        toggleBtn.setAttribute('aria-label', 'Switch to reading mode');
        toggleBtn.title = 'Switch to reading mode';
        setWritingControlsAvailable(true);
        focusBtn.hidden = false;
        typewriterBtn.hidden = false;
        view.focus();
      }
    })();
  });

  // ── EditorHandle ──────────────────────────────────────────────────────────
  const handle: EditorHandle = {
    getDoc(): string {
      return view.state.doc.toString();
    },

    setDoc(next: string): void {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: next },
      });
    },

    insertText(text: string): void {
      const selection = view.state.selection.main;
      view.dispatch({
        changes: { from: selection.from, to: selection.to, insert: text },
        selection: { anchor: selection.from + text.length },
      });
      view.focus();
    },

    insertManagedImages(markdown: string[]): void {
      const selection = view.state.selection.main;
      const insertion = managedImageInsertion(view.state.doc.toString(), selection.from, selection.to, markdown);
      if (!insertion) return;
      view.dispatch({
        changes: { from: selection.from, to: selection.to, insert: insertion.insert },
        selection: { anchor: insertion.caret },
        scrollIntoView: true,
      });
      view.focus();
    },

    focus(): void {
      view.focus();
    },

    setAutosavePaused(paused: boolean): void {
      autosavePaused = paused;
      if (paused) {
        if (debounceTimer !== null) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        pendingSave = false;
        setSaveStatus('paused', 'Saving paused — resolve conflict');
      } else if (!destroyed) {
        delete statusEl.dataset.saveState;
        statusEl.textContent = '';
      }
    },

    async flush(): Promise<void> {
      if (autosavePaused) return;
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (pendingSave && !destroyed) {
        await drainSaves();
      }
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      view.destroy();
      view.dom.removeEventListener('jin-embed-title', handleEmbedTitle);
      for (const url of liveImageUrls.values()) URL.revokeObjectURL(url);
      liveImageUrls.clear();
      liveImagePending.clear();
      liveImageFailed.clear();
      readingHydrationGeneration += 1;
      revokeReadingMedia?.();
      revokeReadingMedia = null;
      document.removeEventListener('pointerdown', dismissMore);
      document.removeEventListener('pointerdown', dismissFooterMenus);
      window.removeEventListener('resize', keepMoreInViewport);
      linkDialog.remove();
    },

    getView(): EditorView {
      return view;
    },
  };

  // Attach handle to parent for controller-level test seam access (§7 D-TEST-STRATEGY).
  Object.defineProperty(parent, '_cmHandle', {
    value: handle,
    configurable: true,
    enumerable: false,
    writable: true,
  });

  return handle;
}
