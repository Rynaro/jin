/**
 * lib/notes/livePreview.ts — CM6 inline live-preview decoration layer.
 *
 * Obsidian "Live Preview" behaviour: markdown markers (HeaderMark, EmphasisMark,
 * StrikethroughMark, CodeMark) are hidden via Decoration.replace({}) on every
 * line the cursor/selection does NOT touch; the active line(s) are revealed raw
 * for editing. The on-disk source is NEVER mutated — this is a pure decoration
 * layer over the same text buffer.
 *
 * Imports: ONLY @codemirror/* and @lezer/* — G-CHOKEPOINT enforced.
 * No markdown-it, no dompurify, no innerHTML.
 */

import { type EditorState, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { isolateHistory } from '@codemirror/commands';
import type { SyntaxNode } from '@lezer/common';
import { CodeXml, CornerDownLeft, ExternalLink, createElement as createLucideElement } from 'lucide';
import { type ManagedImageSource, parseManagedImageSource } from './imageLayout';
import { escapeMarkdownLinkLabel, formatEmbedSource, parseEmbedSource, type EmbedSource, unescapeMarkdownLinkLabel } from './embedSource';
import { formatEmbedTitle, parseEmbedPresentation } from './embedPresentation';
import { createNoteContentButton, createNoteContentControls, createNoteContentGroup, createNoteMediaLayoutGroups, noteContentLabels, noteMediaLabels, setNoteMapAction, showNoteTitleEditor } from './contentControls';
import { cachedNoteLinkPreview, consumeRequestedCardPreview, loadNoteLinkPreview } from './linkPreview';
import { createNoteLinkCardFace, ensureNoteLinkCardMap, hydrateNoteLinkCardFace, looksLikeGoogleMapsLink } from './linkCard';

// ── Exported constants ────────────────────────────────────────────────────────

/**
 * The lezer node names whose text ranges are hidden (replaced with an empty
 * atomic decoration) when the containing line is not active.
 *
 * Size MUST remain 4 — ListMark is handled in the widget branch below and is
 * intentionally NOT added here (G-LP-HIDE_MARK_NODES-SIZE-4 gate).
 */
export const HIDE_MARK_NODES = new Set([
  'HeaderMark',
  'EmphasisMark',
  'StrikethroughMark',
  'CodeMark',
]);

/**
 * Scheme allow-list for link collapse (D-SCHEME / R1).
 * Mirrors markdown.ts:42 ALLOWED_URI_REGEXP — deliberately NOT imported from
 * there because markdown.ts pulls markdown-it + dompurify (G-CHOKEPOINT).
 * Only http/https/mailto links are collapsed; javascript:/file:/data:/relative
 * links stay raw so the #2.5 clickable-open seam is safe by construction.
 */
const SAFE_LINK_SCHEME = /^(?:https?|mailto):/i;

// ── Widget classes ────────────────────────────────────────────────────────────

/**
 * BulletWidget — renders an unordered-list marker (-, *, +) as a "•" glyph
 * when the containing line is not active. The raw marker is never mutated —
 * this is a pure decoration.
 *
 * DOM built with createElement/textContent ONLY — no innerHTML (G-CHOKEPOINT).
 */
export class BulletWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-bullet-glyph';
    span.textContent = '•';
    span.setAttribute('aria-hidden', 'true');
    return span;
  }

  eq(other: WidgetType): boolean {
    return other instanceof BulletWidget;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

/** Render a parsed CommonMark horizontal rule while its source line is inactive. */
export class HorizontalRuleWidget extends WidgetType {
  toDOM(): HTMLElement {
    const rule = document.createElement('hr');
    rule.className = 'cm-horizontal-rule';
    rule.setAttribute('aria-label', 'Horizontal rule');
    return rule;
  }
  eq(other: WidgetType): boolean { return other instanceof HorizontalRuleWidget; }
}

/**
 * CheckboxWidget — renders a GFM task-list marker ([ ]/[x]/[X]) as ☐ or ☑.
 * Covers the whole "- [ ]" range (ListMark.from → TaskMarker.to) so there is
 * never a "• ☐" double — exactly ONE glyph per task item.
 *
 * eq() compares .checked so a [ ]↔[x] edit rebuilds the glyph correctly.
 * DOM built with createElement/textContent ONLY — no innerHTML (G-CHOKEPOINT).
 */
export class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-task-glyph jin-checkbox__mark' + (this.checked ? ' cm-task-glyph--checked' : '');
    span.setAttribute('role', 'checkbox');
    span.setAttribute('aria-checked', this.checked ? 'true' : 'false');
    span.setAttribute('aria-label', this.checked ? 'Mark task incomplete' : 'Mark task complete');
    span.tabIndex = 0;
    return span;
  }

  eq(other: WidgetType): boolean {
    return other instanceof CheckboxWidget && other.checked === this.checked;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

/** Inactive authored link cards occupy one legal CM block widget. */
function renamedLinkCardChange(view: EditorView, from: number, label: string): { from: number; to: number; insert: string } | null {
  let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(Math.min(from + 1, view.state.doc.length), 1);
  while (node && node.name !== 'Link') node = node.parent;
  if (!node) return null;
  const marks: SyntaxNode[] = [];
  let title: SyntaxNode | null = null;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === 'LinkMark') marks.push(child);
    if (child.name === 'LinkTitle') title = child;
  }
  if (marks.length < 2 || !title) return null;
  const titleRaw = view.state.sliceDoc(title.from, title.to);
  const presentation = parseEmbedPresentation(titleRaw.slice(1, -1));
  if (!presentation.hasCard) return null;
  const encodedLabel = escapeMarkdownLinkLabel(label);
  const formattedTitle = formatEmbedTitle({ ...presentation, hasCustomTitle: true }, presentation, presentation.hasLayout);
  const source = view.state.sliceDoc(node.from, node.to);
  const labelStart = marks[0].to - node.from;
  const labelEnd = marks[1].from - node.from;
  const titleStart = title.from - node.from;
  const titleEnd = title.to - node.from;
  const quote = titleRaw[0];
  return {
    from: node.from,
    to: node.to,
    insert: `${source.slice(0, labelStart)}${encodedLabel}${source.slice(labelEnd, titleStart)}${quote}${formattedTitle}${quote}${source.slice(titleEnd)}`,
  };
}

export class LinkCardWidget extends WidgetType {
  constructor(readonly label: string, readonly href: string, readonly from: number, readonly canEdit = true, readonly hasCustomTitle = false) { super(); }

  toDOM(view: EditorView): HTMLElement {
    const card = document.createElement('div');
    card.className = 'cm-link-card-widget';
    const labels = noteContentLabels();
    const face = createNoteLinkCardFace(this.label, this.href);
    const edit = document.createElement(this.canEdit ? 'button' : 'div');
    const focusSource = (): void => {
      view.dispatch({ selection: { anchor: this.from + 1 }, scrollIntoView: true });
      view.focus();
    };
    if (edit instanceof HTMLButtonElement) {
      edit.type = 'button';
      edit.dataset.cmLinkFocus = String(this.from);
      edit.setAttribute('aria-label', `${labels.editCard}: ${this.label}`);
      edit.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault(); event.stopPropagation();
        focusSource();
      });
      face.thumbnail.addEventListener('pointerdown', event => event.stopPropagation());
      face.thumbnail.addEventListener('mousedown', event => event.stopPropagation());
      face.thumbnail.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        focusSource();
      });
    }
    edit.className = 'cm-link-card-widget__edit';
    edit.append(face.copy);
    const controls = createNoteContentControls(`Link: ${this.label}`, labels.controls, 'cm-link-card-widget__controls');
    face.metadata.replaceChildren(edit, controls.root);
    const open = createNoteContentButton(labels.open, { action: true, compactLabel: labels.openShort });
    open.classList.add('cm-link-card-widget__open');
    open.prepend(createLucideElement(ExternalLink, { 'aria-hidden': 'true', 'stroke-width': '1.75' }));
    open.dataset.cmLinkOpen = this.href;
    open.dataset.cmLinkFocus = String(this.from);
    const source = createNoteContentButton(`${labels.editLinkMarkdown}: ${this.label}`, { action: true, compactLabel: labels.edit });
    source.classList.add('cm-link-card-widget__source');
    source.dataset.cmLinkFocus = String(this.from);
    source.prepend(createLucideElement(CodeXml, { 'aria-hidden': 'true', 'stroke-width': '1.75' }));
    const rename = createNoteContentButton(labels.renameTitle, { action: true, compactLabel: labels.renameTitle });
    rename.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation();
      showNoteTitleEditor(rename, labels, face.title.textContent ?? this.label, title => {
        const line = view.state.doc.lineAt(this.from);
        const source = parseEmbedSource(line.text, typeof window === 'undefined' ? '' : window.location.origin);
        if (source) {
          const insert = formatEmbedSource(source, { size: source.presentation.size, align: source.presentation.align }, { label: title, customTitle: true, preserveLayout: true });
          if (insert !== line.text) view.dispatch({ changes: { from: line.from, to: line.to, insert }, scrollIntoView: true, annotations: isolateHistory.of('full') });
          return;
        }
        const change = renamedLinkCardChange(view, this.from, title);
        if (change) view.dispatch({ changes: change, scrollIntoView: true, annotations: isolateHistory.of('full') });
      });
    });
    const inline = createNoteContentButton(labels.showInline, { action: true, compactLabel: labels.showInline });
    inline.dataset.cmInlineLinkControl = 'card'; inline.dataset.cmLinkFocus = String(this.from);
    const previewLabel = looksLikeGoogleMapsLink(this.href) ? labels.loadMap : labels.loadPreview;
    const preview = createNoteContentButton(previewLabel, { action: true, compactLabel: previewLabel });
    preview.classList.add('cm-link-card-widget__preview-action');
    if (looksLikeGoogleMapsLink(this.href)) setNoteMapAction(preview, labels.loadMap);
    // This action owns its click locally. Keep CodeMirror from selecting the
    // source range before its asynchronous preview request can begin.
    preview.addEventListener('pointerdown', event => event.stopPropagation());
    preview.addEventListener('mousedown', event => event.stopPropagation());
    preview.addEventListener('click', async () => {
      preview.disabled = true;
      try {
        const result = await loadNoteLinkPreview(this.href);
        const kind = hydrateNoteLinkCardFace(face, result, this.hasCustomTitle);
        if (kind === 'map') {
          ensureNoteLinkCardMap(card, result, Boolean(card.querySelector('.jin-link-card__map')));
          setNoteMapAction(preview, labels.reloadMap);
        } else preview.hidden = true;
      } catch {
        preview.textContent = labels.retryPreview;
      } finally {
        preview.disabled = false;
      }
    });
    controls.actions.append(...(this.canEdit ? [rename, source, open, inline] : [open]));
    card.append(face.root, preview);
    const cached = cachedNoteLinkPreview(this.href);
    if (cached) {
      const kind = hydrateNoteLinkCardFace(face, cached, this.hasCustomTitle);
      if (kind === 'map') setNoteMapAction(preview, labels.loadMap);
      else preview.hidden = true;
    }
    if (consumeRequestedCardPreview(view, this.from, this.href)) preview.click();
    return card;
  }

  eq(other: WidgetType): boolean {
    return other instanceof LinkCardWidget && other.label === this.label && other.href === this.href && other.from === this.from && other.canEdit === this.canEdit && other.hasCustomTitle === this.hasCustomTitle;
  }

  ignoreEvent(): boolean { return false; }
}

/** Compact, on-demand actions for an authored link embedded in prose. */
export class InlineLinkControlsWidget extends WidgetType {
  constructor(readonly from: number, readonly href: string, readonly label: string, readonly canShowAsCard = true, readonly card = false) { super(); }
  toDOM(): HTMLElement {
    const labels = noteContentLabels();
    const wrap = document.createElement('span');
    wrap.className = 'cm-inline-link-controls';
    wrap.dataset.cmInlineLinkControls = String(this.from);
    const controls = createNoteContentControls(`Link: ${this.label}`, labels.controls, 'cm-inline-link-controls__disclosure');
    const action = (kind: 'open' | 'edit' | 'card', label: string, icon?: typeof ExternalLink, disabled = false): void => {
      const button = createNoteContentButton(label, { compactLabel: icon ? undefined : label, action: true });
      button.dataset.cmInlineLinkControl = kind; button.dataset.cmLinkFocus = String(this.from);
      if (kind === 'open') button.dataset.cmLinkOpen = this.href;
      if (icon) button.append(createLucideElement(icon, { 'aria-hidden': 'true', 'stroke-width': '1.75' }));
      button.disabled = disabled; controls.actions.append(button);
    };
    action('open', labels.open, ExternalLink);
    action('edit', labels.edit, CodeXml);
    action('card', this.card ? labels.showInline : labels.showAsCard, undefined, !this.card && !this.canShowAsCard);
    wrap.append(controls.root);
    return wrap;
  }
  eq(other: WidgetType): boolean { return other instanceof InlineLinkControlsWidget && other.from === this.from && other.href === this.href && other.label === this.label && other.canShowAsCard === this.canShowAsCard && other.card === this.card; }
  ignoreEvent(): boolean { return false; }
}

/** Card promotion may split prose, so restrict it to ordinary document paragraphs. */
export function canPromoteLinkCard(node: SyntaxNode): boolean {
  const occurrence = node.name === 'URL' && node.parent?.name === 'Autolink' ? node.parent : node;
  return occurrence.parent?.name === 'Paragraph' && occurrence.parent.parent?.name === 'Document' && occurrence.name !== 'Autolink';
}

/** Match the source-embed field's conservative standalone paragraph rule. */
function standaloneEmbedAtLine(state: EditorState, lineNumber: number): EmbedSource | null {
  const line = state.doc.line(lineNumber);
  const before = lineNumber === 1 ? '' : state.doc.line(lineNumber - 1).text.trim();
  const after = lineNumber === state.doc.lines ? '' : state.doc.line(lineNumber + 1).text.trim();
  if (before || after) return null;
  return parseEmbedSource(line.text, typeof window === 'undefined' ? '' : window.location.origin);
}

function isHttpActionLink(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

// ── Core pure function ────────────────────────────────────────────────────────

/**
 * buildLivePreviewDecorations — pure, state-testable decoration builder.
 *
 * @param state   - Current EditorState (provides doc + selection + syntax tree).
 * @param ranges  - Optional viewport ranges to iterate (default: full doc).
 * @returns       A DecorationSet of Decoration.replace({}) over every hidden
 *                marker range. Active-line markers are absent from the set.
 *
 * Never throws — partial / unterminated markdown has no completed parent node
 * in the tree and is simply left raw (no decoration emitted).
 */
export function buildLivePreviewDecorations(
  state: EditorState,
  ranges: readonly { from: number; to: number }[] = [{ from: 0, to: state.doc.length }],
  canEditLinks = true,
): DecorationSet {
  // Build the active-line set: union over ALL selection ranges.
  const activeLines = new Set<number>();
  for (const r of state.selection.ranges) {
    const fromLine = state.doc.lineAt(r.from).number;
    const toLine   = state.doc.lineAt(r.to).number;
    for (let ln = fromLine; ln <= toLine; ln++) {
      activeLines.add(ln);
    }
  }

  const builder = new RangeSetBuilder<Decoration>();
  const replaceDecoration = Decoration.replace({});

  for (const range of ranges) {
    syntaxTree(state).iterate({
      from: range.from,
      to:   range.to,
      enter(node) {
        if (node.name === 'URL' && node.node.parent?.name !== 'Image' && node.node.parent?.name !== 'Link') {
          const href = state.doc.sliceString(node.from, node.to);
          const occurrence = node.node.parent?.name === 'Autolink' ? node.node.parent : node.node;
          if (standaloneEmbedAtLine(state, state.doc.lineAt(occurrence.from).number)) return false;
          if (isHttpActionLink(href)) builder.add(occurrence.from, occurrence.to, Decoration.mark({ class: 'cm-link-label cm-plain-link-label' }));
          if (canEditLinks && isHttpActionLink(href)) builder.add(occurrence.to, occurrence.to, Decoration.widget({ widget: new InlineLinkControlsWidget(occurrence.from, href, state.doc.sliceString(occurrence.from, occurrence.to), canPromoteLinkCard(occurrence)), side: 1 }));
          return;
        }
        if (node.name === 'HorizontalRule') {
          const line = state.doc.lineAt(node.from);
          if (activeLines.has(line.number)) return;
          builder.add(line.from, line.to, Decoration.replace({ widget: new HorizontalRuleWidget(), block: true }));
          return false;
        }
        // ── Link-collapse branch: [label](url) on inactive lines ──────────────
        // Hides the link syntax and styles the label text as a link.
        // Spec: 2026-06-28-jin-notes-lp-links.yaml stories LPK-1/LPK-2.
        if (node.name === 'Link') {
          const lineNo = state.doc.lineAt(node.from).number;

          const n = node.node; // materialize SyntaxNode

          // Collect LinkMark children and URL child; detect nested markup (D-NESTED).
          // The label is NOT a node — computed as [open.to, closeB.from).
          const linkMarks: Array<{ from: number; to: number }> = [];
          let urlNode: { from: number; to: number } | null = null;
          let cardMarker = false;
          let customTitle = false;
          let hasNested = false;

          let child = n.firstChild;
          while (child) {
            if (child.name === 'LinkMark') {
              linkMarks.push(child);
            } else if (child.name === 'URL') {
              urlNode = child;
            } else if (child.name === 'LinkTitle') {
              const title = state.doc.sliceString(child.from, child.to);
              const presentation = parseEmbedPresentation(title.slice(1, -1));
              cardMarker = presentation.hasCard;
              customTitle = presentation.hasCustomTitle;
            } else if (child.name === 'Escape') {
              // Escaped literal label punctuation is text, not nested markup.
            } else {
              // Any child name ∉ {LinkMark, URL, LinkTitle} ⇒ nested markup (R2).
              hasNested = true;
            }
            child = child.nextSibling;
          }

          // Guards (D-COLLAPSE-RULE): need a URL, >=4 LinkMarks, no nested markup.
          // Return void (not false) so the HIDE branch still sees any inner marks.
          if (!urlNode || linkMarks.length < 4 || hasNested) return;

          const open  = linkMarks[0]; // LinkMark '[' (first child)
          const closeB = linkMarks[1]; // LinkMark ']' (second child)
          const lf = open.to;          // label from (char after '[')
          const lt = closeB.from;      // label to (char before ']')

          if (lt <= lf) return; // empty label — degrade to raw

          // Scheme guard (R1 / D-SCHEME) — local const to avoid markdown.ts import.
          const urlText = state.doc.sliceString(urlNode.from, urlNode.to);
          if (!SAFE_LINK_SCHEME.test(urlText)) return; // unsafe scheme → raw
          const canShowAsCard = canPromoteLinkCard(n);
          const line = state.doc.lineAt(node.from);
          if (standaloneEmbedAtLine(state, line.number)) return false;
          if (canEditLinks && activeLines.has(lineNo)) {
            if (isHttpActionLink(urlText)) builder.add(node.to, node.to, Decoration.widget({ widget: new InlineLinkControlsWidget(node.from, urlText, state.doc.sliceString(lf, lt), canShowAsCard, cardMarker), side: 1 }));
            return false;
          }
          if (activeLines.has(lineNo)) return;

          const wholeLine = line.text.trim() === state.doc.sliceString(node.from, node.to);
          // Provider cards are rendered by jinSourceEmbedPreview so they retain
          // explicit-load and layout controls. Do not stack LinkCardWidget over
          // the same source range.
          if (cardMarker && wholeLine && parseEmbedSource(line.text, typeof window === 'undefined' ? '' : window.location.origin)) return false;
          if (cardMarker && wholeLine && SAFE_LINK_SCHEME.test(urlText)) {
            const label = unescapeMarkdownLinkLabel(state.doc.sliceString(lf, lt));
            builder.add(line.from, line.to, Decoration.replace({ widget: new LinkCardWidget(label, urlText, line.from, canEditLinks, customTitle), block: true }));
            return false;
          }
          // Emit 3 decorations in strictly ascending from-order (critical for
          // RangeSetBuilder — any out-of-order add throws).
          builder.add(node.from, open.to, Decoration.replace({}));           // hide '['
          const labelClass = cardMarker && wholeLine
            ? 'cm-link-label cm-link-card-label'
            : 'cm-link-label';
          let linkHost = '';
          if (cardMarker && wholeLine) {
            try { linkHost = new URL(urlText).hostname; } catch { /* safe scheme may be non-hierarchical */ }
          }
          builder.add(lf, lt, Decoration.mark({
            class: labelClass,
            attributes: linkHost ? { 'data-link-host': linkHost } : undefined,
          })); // style label/card
          builder.add(closeB.from, node.to, Decoration.replace({}));         // hide '](url)'
          if (canEditLinks && !cardMarker && isHttpActionLink(urlText)) builder.add(node.to, node.to, Decoration.widget({ widget: new InlineLinkControlsWidget(node.from, urlText, state.doc.sliceString(lf, lt), canShowAsCard), side: 1 }));

          return false; // skip children: link syntax fully handled by the 3 decorations
        }

        // ── ListMark branch: widget-replace (NOT in HIDE_MARK_NODES) ──────────
        // Handles BulletList markers as "•" glyphs and GFM task markers as ☐/☑.
        // Ordered-list numbers and active-line markers are always left raw.
        if (node.name === 'ListMark') {
          const lineNo = state.doc.lineAt(node.from).number;
          const n = node.node; // materialize SyntaxNode
          const listItem = n.parent;
          const list = listItem?.parent;
          if (activeLines.has(lineNo)) {
            // Keep editable Markdown source visible while making the active list
            // line easy to find without changing layout or selection behaviour.
            // Ordered markers retain their established, source-only behaviour.
            if (list?.name === 'BulletList') {
              builder.add(node.from, node.from, Decoration.line({ class: 'cm-list-line--active' }));
              builder.add(node.from, node.to, Decoration.mark({ class: 'cm-list-marker--active' }));
            }
            return;
          }

          if (list?.name === 'OrderedList') return; // ordered numbers — untouched
          if (list?.name !== 'BulletList') return;   // defensive: bullet lists only

          const task = listItem!.getChild('Task');
          if (task) {
            // Task item: ONE checkbox widget over [ListMark.from, TaskMarker.to).
            // This SUBSUMES the bullet — never "• ☐" (G-LP-NO-DOUBLE-BULLET).
            const taskMarker = task.getChild('TaskMarker');
            if (!taskMarker) return; // half-typed: degrade to plain bullet
            const checked = /^\[[xX]\]$/.test(
              state.doc.sliceString(taskMarker.from, taskMarker.to),
            );
            builder.add(
              node.from,
              taskMarker.to,
              Decoration.replace({ widget: new CheckboxWidget(checked) }),
            );
            return;
          }

          // Plain unordered bullet: "•" glyph over the 1-char ListMark only.
          builder.add(node.from, node.to, Decoration.replace({ widget: new BulletWidget() }));
          return;
        }

        // ── QuoteMark branch: blockquote bar + > hide (NOT in HIDE_MARK_NODES) ─
        // Emits a Decoration.line (left bar via CSS) on EVERY blockquote line
        // unconditionally, and hides the '>' marker via Decoration.replace({}) on
        // inactive lines only (bar persists on the active line — D-QUOTE-BAR-ACTIVE).
        // Spec: 2026-06-28-jin-notes-lp-blockquote.yaml stories LPQ-1/LPQ-2.
        //
        // ORDERING: Decoration.line startSide=-2e8 < Decoration.replace startSide~5e8.
        // QuoteMark is the leading token of its line (lezer-verified), so line.from is
        // the smallest `from` on this line. Emitting line@line.from FIRST, then the
        // QuoteMark replace, keeps the shared RangeSetBuilder monotonic with no
        // collect-and-sort (D-QUOTE-ORDER / R1).
        if (node.name === 'QuoteMark') {
          const line = state.doc.lineAt(node.from);
          const lineNo = line.number;
          // D-QUOTE-LINE-START-GUARD: only emit the line decoration when this
          // QuoteMark is the first character of the line. This gives exactly one
          // bar per top-level quote line and prevents a throw for nested '>>'
          // (the inner QuoteMark is not at line.from) and list-wrapped quotes
          // '- > q' where the QuoteMark is mid-line (D-QUOTE-NESTED / R2).
          if (node.from === line.from) {
            builder.add(line.from, line.from, Decoration.line({ class: 'cm-blockquote-line' }));
          }
          // D-QUOTE-BAR-ACTIVE: bar already added; skip the '>' hide on the active
          // line so the raw '>' is revealed for editing while the bar persists.
          if (activeLines.has(lineNo)) return;
          // D-QUOTE-TRAILING-SPACE: eat one trailing space (mirrors HeaderMark rule
          // at :236-240) so '> ' disappears fully. Conditional: never eats '\n'
          // (CM6 plugin constraint — replace must not cross a line break).
          let markTo = node.to;
          if (state.doc.sliceString(markTo, markTo + 1) === ' ') markTo += 1;
          builder.add(node.from, markTo, Decoration.replace({}));
          return; // QuoteMark fully handled; do not fall through to HIDE_MARK_NODES
        }

        // ── Existing HIDE_MARK_NODES branch (unchanged) ───────────────────────
        if (!HIDE_MARK_NODES.has(node.name)) return;
        const lineNo = state.doc.lineAt(node.from).number;
        if (activeLines.has(lineNo)) return; // revealed — skip

        let markTo = node.to;
        // K-LP-3: HeaderMark trailing-space eat — eat one space so "# " hides fully
        // and heading text goes flush-left.
        if (node.name === 'HeaderMark' && state.doc.sliceString(markTo, markTo + 1) === ' ') {
          markTo += 1;
        }
        builder.add(node.from, markTo, replaceDecoration);
      },
    });
  }

  return builder.finish();
}

// ── Fenced-code background ──────────────────────────────────────────────────────

/**
 * buildCodeBlockDecorations — line-background decorations for fenced/indented code.
 *
 * Adds Decoration.line({ class: 'cm-code-line' }) to every line inside a FencedCode
 * (or indented CodeBlock) node so the editor can tint the block and stop code from
 * blending into the surrounding prose (D-CODE-BG). Pure + position-only; unlike the
 * marker-hiding builder there is NO active-line logic — the tint is always on, so a
 * code block keeps its background even while the caret is inside it.
 *
 * Separate from buildLivePreviewDecorations (and its own RangeSetBuilder) on purpose:
 * this set contains ONLY line decorations, so it stays trivially monotonic and never
 * interleaves with the replace/mark ranges the live-preview builder emits.
 */
// Memoized decoration variants for the four positional cases of a code-block
// line. Built once outside the function so repeated calls share the same objects.
const lineDecoBase = Decoration.line({ class: 'cm-code-line' });
const lineDecoFirst = Decoration.line({ class: 'cm-code-line cm-code-line--first' });
const lineDecoLast = Decoration.line({ class: 'cm-code-line cm-code-line--last' });
const lineDecoSingle = Decoration.line({ class: 'cm-code-line cm-code-line--first cm-code-line--last' });

export function buildCodeBlockDecorations(
  state: EditorState,
  ranges: readonly { from: number; to: number }[] = [{ from: 0, to: state.doc.length }],
): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();

  for (const range of ranges) {
    syntaxTree(state).iterate({
      from: range.from,
      to: range.to,
      enter(node) {
        if (node.name !== 'FencedCode' && node.name !== 'CodeBlock') return;

        const startLine = state.doc.lineAt(node.from).number;
        // node.to can sit at the start of the line AFTER the closing fence; clamp
        // with (node.to - 1) so we never tint the following prose line.
        const endLine = state.doc.lineAt(Math.max(node.from, node.to - 1)).number;
        for (let ln = startLine; ln <= endLine; ln++) {
          const line = state.doc.line(ln);
          const isFirst = ln === startLine;
          const isLast = ln === endLine;
          let deco: Decoration;
          if (isFirst && isLast) deco = lineDecoSingle;
          else if (isFirst) deco = lineDecoFirst;
          else if (isLast) deco = lineDecoLast;
          else deco = lineDecoBase;
          builder.add(line.from, line.from, deco);
        }
        return false; // children (CodeMark/CodeInfo/CodeText) need no per-line bg
      },
    });
  }

  return builder.finish();
}

/**
 * jinCodeBlockBackground() — CM6 Extension that tints fenced/indented code lines.
 * Rebuilds on docChanged | viewportChanged (no selection dependency — the tint is
 * caret-independent). Always-on; not compartmented.
 */
export function jinCodeBlockBackground() {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildCodeBlockDecorations(view.state, view.visibleRanges);
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = buildCodeBlockDecorations(update.view.state, update.view.visibleRanges);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    },
  );
}

// ── Atomic projection ─────────────────────────────────────────────────────────

/**
 * atomicDecorationsOf — pure projection that filters a DecorationSet to only
 * replace/widget decorations, dropping mark decorations.
 *
 * Mark decorations have `spec.class` truthy and no `spec.widget`. They must
 * NOT be atomic so the cm-link-label text stays normally selectable/clickable
 * (D-ATOMIC). Replace/widget decorations (hidden link syntax, bullet/checkbox
 * glyphs) remain atomic to prevent the caret from becoming trapped inside a
 * hidden range.
 *
 * This is identity for non-link docs (all existing decorations are
 * replace/widget) — regression-safe. Exported for unit testing (G-LP-LINK-ATOMIC).
 */
export function atomicDecorationsOf(set: DecorationSet): DecorationSet {
  const out = new RangeSetBuilder<Decoration>();
  const cursor = set.iter();
  while (cursor.value !== null) {
    const spec = (cursor.value as unknown as { spec: Record<string, unknown> }).spec;
    // Drop mark decorations (spec.class truthy, no spec.widget); keep all others.
    if (!spec['class'] || spec['widget']) {
      out.add(cursor.from, cursor.to, cursor.value);
    }
    cursor.next();
  }
  return out.finish();
}

// ── Task-checkbox click handler ───────────────────────────────────────────────

/**
 * taskCheckboxClickHandler — CM6 extension that toggles GFM task-list checkboxes
 * on `mousedown` without moving the caret or re-mounting the editor.
 *
 * Intercepts `mousedown` on `.cm-task-glyph` elements (rendered by CheckboxWidget
 * on inactive task lines). Resolves the clicked line via `view.posAtDOM`, which
 * returns the widget's start position (ListMark.from) — always on the task line.
 * `doc.lineAt(pos)` corrects any imprecision to the exact line object. The task-
 * marker regex then finds the bracket-state character's absolute position, and a
 * single-character replacement toggles `' '` ↔ `'x'`.
 *
 * This is a normal doc change → triggers the existing debounced autosave and
 * rebuilds live-preview decorations so the glyph flips ☐ ↔ ☑. Caret-safe
 * (does not touch the selection or the autosave-reconcile path).
 *
 * Import boundary: @codemirror/* only — G-CHOKEPOINT enforced.
 * `buildLivePreviewDecorations` and `CheckboxWidget` are kept pure/position-free
 * (no doc position baked into the widget — position is resolved here at click time).
 */
export const taskCheckboxClickHandler = EditorView.domEventHandlers({
  mousedown(event: MouseEvent, view: EditorView): boolean {
    const target = event.target as HTMLElement | null;
    const glyph = target?.closest('.cm-task-glyph') as HTMLElement | null;
    if (!glyph) return false;

    // Resolve the doc position of the clicked widget.
    // posAtDOM returns the widget boundary position (ListMark.from), which is
    // always on the task line. lineAt corrects any rounding to the exact line.
    let pos: number;
    try {
      pos = view.posAtDOM(glyph);
    } catch {
      return false; // defensive: widget not yet in the view DOM
    }

    const line = view.state.doc.lineAt(pos);

    // Match the task-marker prefix: group 1 = indent + bullet + ' [', group 2 = ' '|'x'|'X', group 3 = ']'
    const match = /^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\])/.exec(line.text);
    if (!match) return false;

    // Absolute position of the bracket-state character (the ' ', 'x', or 'X')
    const boxPos = line.from + match[1].length;
    const next = match[2] === ' ' ? 'x' : ' ';

    view.dispatch({ changes: { from: boxPos, to: boxPos + 1, insert: next } });
    event.preventDefault();
    return true; // consume — do NOT move the caret or reveal raw markdown
  },
  keydown(event: KeyboardEvent, view: EditorView): boolean {
    if (event.key !== ' ' && event.key !== 'Enter') return false;
    const target = event.target as HTMLElement | null;
    const glyph = target?.closest('.cm-task-glyph') as HTMLElement | null;
    if (!glyph) return false;
    let pos: number;
    try { pos = view.posAtDOM(glyph); } catch { return false; }
    const line = view.state.doc.lineAt(pos);
    const match = /^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\])/.exec(line.text);
    if (!match) return false;
    const boxPos = line.from + match[1].length;
    view.dispatch({ changes: { from: boxPos, to: boxPos + 1, insert: match[2] === ' ' ? 'x' : ' ' } });
    event.preventDefault();
    return true;
  },
});

// ── StateField wrapper ────────────────────────────────────────────────────────

/**
 * jinLivePreview() — returns the CM6 Extension that wires the decoration layer
 * and the atomicRanges facet.
 *
 * A StateField is required because authored cards are legal block widgets;
 * ViewPlugin decorations cannot change vertical geometry in CodeMirror.
 * Decorations are rebuilt on document or selection changes.
 *
 * atomicRanges == the SAME replace DecorationSet (single source of truth).
 * Active-line markers are absent from the set → never atomic → no caret trap.
 */
export function jinLivePreview(canEditLinks = true) {
  return StateField.define<DecorationSet>({
    create: state => buildLivePreviewDecorations(state, undefined, canEditLinks),
    update(value, transaction) {
      return transaction.docChanged || transaction.selection ? buildLivePreviewDecorations(transaction.state, undefined, canEditLinks) : value;
    },
    provide: field => [
      EditorView.decorations.from(field),
      EditorView.atomicRanges.of(view => atomicDecorationsOf(view.state.field(field))),
    ],
  });
}

type TableAlignment = 'left' | 'center' | 'right';

class TableWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly rows: string[][],
    readonly alignments: Array<TableAlignment | null>,
  ) { super(); }
  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-table-widget'; wrap.dataset.cmTableFocus = String(this.from); wrap.tabIndex = 0;
    wrap.setAttribute('role', 'button'); wrap.setAttribute('aria-label', 'Table preview. Focus to edit source.');
    const table = document.createElement('table');
    this.rows.forEach((row, i) => {
      const tr = document.createElement('tr');
      row.forEach((value, column) => {
        const cell = document.createElement(i ? 'td' : 'th');
        const alignment = this.alignments[column];
        if (alignment) cell.setAttribute('align', alignment);
        cell.textContent = value;
        tr.appendChild(cell);
      });
      table.appendChild(tr);
    });
    wrap.appendChild(table); return wrap;
  }
  eq(other: WidgetType): boolean {
    return other instanceof TableWidget
      && other.from === this.from
      && JSON.stringify(other.rows) === JSON.stringify(this.rows)
      && JSON.stringify(other.alignments) === JSON.stringify(this.alignments);
  }
  ignoreEvent(): boolean { return false; }
}

/** Reveal an otherwise single-image source line without changing its Markdown. */
export const revealManagedImageSource = StateEffect.define<number | null>();
export const revealSourceEmbedSource = StateEffect.define<number | null>();

class ManagedImageWidget extends WidgetType {
  constructor(readonly from: number, readonly image: ManagedImageSource, readonly canEditImage: boolean) { super(); }
  toDOM(): HTMLElement {
    const wrap = document.createElement('figure');
    wrap.className = 'cm-managed-image-placeholder';
    wrap.dataset.cmImageFocus = String(this.from);
    wrap.dataset.jinAssetHash = this.image.hash;
    wrap.dataset.jinAssetLabel = this.image.label || `Attachment ${this.image.hash.slice(0, 12)}`;
    if (this.image.hasLayout) {
      wrap.dataset.imageSize = this.image.size;
      wrap.dataset.imageAlign = this.image.align;
    }
    if (!this.canEditImage) return wrap;
    const labels = noteMediaLabels('image');
    const contentControls = createNoteContentControls(wrap.dataset.jinAssetLabel, labels.layout, 'cm-managed-image-controls');
    const controls = contentControls.root;
    const actionActions = createNoteContentGroup(labels.actions); actionActions.classList.add('cm-managed-image-controls__group--actions');
    const { sizes: sizeActions, placements: placementActions } = createNoteMediaLayoutGroups({ labels, size: this.image.size, align: this.image.align, onSize: (button, size) => { button.dataset.cmImageControl = 'size'; button.dataset.imageSize = size; }, onAlign: (button, align) => { button.dataset.cmImageControl = 'align'; button.dataset.imageAlign = align; } });
    sizeActions.classList.add('cm-managed-image-controls__group--size'); placementActions.classList.add('cm-managed-image-controls__group--placement');
    const continueBelow = createNoteContentButton(labels.below, { action: true, compactLabel: labels.belowShort }); continueBelow.dataset.cmImageControl = 'below'; actionActions.append(continueBelow);
    continueBelow.prepend(createLucideElement(CornerDownLeft, { 'aria-hidden': 'true', 'stroke-width': '1.75' }));
    const editMarkdown = createNoteContentButton(labels.source, { action: true, compactLabel: labels.sourceShort }); editMarkdown.dataset.cmImageControl = 'source'; actionActions.append(editMarkdown);
    editMarkdown.prepend(createLucideElement(CodeXml, { 'aria-hidden': 'true', 'stroke-width': '1.75' }));
    const layoutOptions = contentControls.options;
    layoutOptions.className = 'cm-managed-image-controls__options';
    layoutOptions.append(sizeActions, placementActions);
    contentControls.actions.replaceWith(actionActions);
    wrap.append(controls);
    return wrap;
  }
  eq(other: WidgetType): boolean {
    return other instanceof ManagedImageWidget && other.from === this.from && other.canEditImage === this.canEditImage && JSON.stringify(other.image) === JSON.stringify(this.image);
  }
  ignoreEvent(): boolean { return false; }
}

class SourceEmbedWidget extends WidgetType {
  constructor(readonly from: number, readonly source: EmbedSource, readonly canEditEmbed: boolean) { super(); }
  toDOM(): HTMLElement {
    const wrap = document.createElement('figure');
    wrap.className = 'cm-source-embed-widget';
    wrap.dataset.cmEmbedFocus = String(this.from);
    wrap.dataset.embedHref = this.source.href;
    wrap.dataset.embedMediaKind = this.source.mediaKind;
    wrap.dataset.embedLabel = this.source.label;
    wrap.dataset.embedEditable = String(this.canEditEmbed);
    if (this.source.presentation.hasLayout) {
      wrap.dataset.embedSize = this.source.presentation.size;
      wrap.dataset.embedAlign = this.source.presentation.align;
    }
    const preview = document.createElement('div');
    preview.className = 'cm-source-embed-widget__preview';
    const title = document.createElement('figcaption');
    const previewTitle = this.source.presentation.hasCustomTitle
      ? this.source.label
      : (this.source.embed?.title ?? (this.source.label || 'External image'));
    title.textContent = previewTitle;
    const labels = noteMediaLabels('embed');
    const isMap = this.source.embed?.provider === 'maps';
    const loadLabel = isMap ? labels.loadMap : labels.load;
    const load = createNoteContentButton(`${loadLabel}: ${previewTitle}`, { action: true, compactLabel: loadLabel });
    load.classList.add('cm-source-embed-widget__load');
    if (isMap) setNoteMapAction(load, loadLabel, `${loadLabel}: ${previewTitle}`);
    load.addEventListener('click', () => {
      const frame = this.source.mediaKind === 'image' ? document.createElement('img') : document.createElement('iframe');
      frame.src = this.source.mediaKind === 'image' ? this.source.href : (this.source.embed?.source ?? this.source.href); frame.title = previewTitle; frame.loading = isMap ? 'eager' : 'lazy';
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      if (frame instanceof HTMLIFrameElement) {
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-presentation');
        frame.setAttribute('allow', 'accelerometer; encrypted-media; gyroscope; picture-in-picture; fullscreen');
      } else frame.alt = this.source.label;
      if (isMap) {
        setNoteMapAction(load, labels.reloadMap, `${labels.reloadMap}: ${previewTitle}`);
        preview.replaceChildren(title, frame, load, original);
      } else preview.replaceChildren(frame, original);
    }, isMap ? undefined : { once: true });
    const originalLabel = isMap ? labels.openMap : labels.openOriginal;
    const original = createNoteContentButton(originalLabel, { action: true, compactLabel: originalLabel });
    original.dataset.cmLinkOpen = this.source.href; original.dataset.cmLinkFocus = String(this.from);
    preview.append(title, load, original);
    wrap.append(preview);
    if (!this.canEditEmbed) return wrap;
    const controls = createNoteContentControls(this.source.label, labels.layout, 'cm-source-embed-widget__controls');
    const { sizes, placements } = createNoteMediaLayoutGroups({ labels, size: this.source.presentation.size, align: this.source.presentation.align, onSize: (button, size) => { button.dataset.cmEmbedControl = 'size'; button.dataset.cmEmbedFocus = String(this.from); button.dataset.embedSize = size; }, onAlign: (button, align) => { button.dataset.cmEmbedControl = 'align'; button.dataset.cmEmbedFocus = String(this.from); button.dataset.embedAlign = align; } });
    controls.options.append(sizes, placements);
    const edit = createNoteContentButton(labels.source, { action: true, compactLabel: labels.sourceShort });
    edit.dataset.cmEmbedEdit = String(this.from); controls.actions.append(edit);
    const rename = createNoteContentButton(noteContentLabels().renameTitle, { action: true, compactLabel: noteContentLabels().renameTitle });
    rename.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation();
      showNoteTitleEditor(rename, noteContentLabels(), previewTitle, title => {
        wrap.dispatchEvent(new CustomEvent('jin-embed-title', { bubbles: true, detail: { from: this.from, title } }));
      });
    });
    controls.actions.prepend(rename);
    wrap.append(controls.root);
    return wrap;
  }
  // A fully equal widget needs no DOM work. Layout-only changes flow through
  // updateDOM below so a previously loaded iframe keeps its playback state.
  eq(other: WidgetType): boolean {
    return other instanceof SourceEmbedWidget && other.from === this.from && other.canEditEmbed === this.canEditEmbed
      && JSON.stringify(other.source) === JSON.stringify(this.source);
  }
  updateDOM(dom: HTMLElement): boolean {
    if (!(dom instanceof HTMLElement)) return false;
    if (dom.dataset.embedHref !== this.source.href
      || dom.dataset.cmEmbedFocus !== String(this.from)
      || dom.dataset.embedMediaKind !== this.source.mediaKind
      || dom.dataset.embedLabel !== this.source.label
      || dom.dataset.embedEditable !== String(this.canEditEmbed)) return false;
    if (this.source.presentation.hasLayout) {
      dom.dataset.embedSize = this.source.presentation.size;
      dom.dataset.embedAlign = this.source.presentation.align;
    } else {
      delete dom.dataset.embedSize; delete dom.dataset.embedAlign;
    }
    for (const button of dom.querySelectorAll<HTMLButtonElement>('[data-cm-embed-control]')) {
      const active = button.dataset.cmEmbedControl === 'size'
        ? button.dataset.embedSize === this.source.presentation.size
        : button.dataset.embedAlign === this.source.presentation.align;
      button.setAttribute('aria-pressed', String(active));
    }
    return true;
  }
  ignoreEvent(): boolean { return false; }
}

/** Render a verified-local image marker as a widget unless its source line is active. */
export function jinManagedImagePreview(editable = true) {
  const make = (state: EditorState, revealedFrom: number | null): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    const codeRanges: Array<{ from: number; to: number }> = [];
    syntaxTree(state).iterate({
      enter(node) {
        if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'IndentedCode') {
          codeRanges.push({ from: node.from, to: node.to });
          return false;
        }
      },
    });
    for (let n = 1; n <= state.doc.lines; n++) {
      const line = state.doc.line(n);
      if (codeRanges.some(range => range.from <= line.from && range.to >= line.to)) continue;
      const image = parseManagedImageSource(line.text);
      // Managed images stay directly manipulable while the editor has focus.
      // Their Markdown is shown only after the explicit Edit image source action.
      if (!image || revealedFrom === line.from) continue;
      builder.add(line.from, line.to, Decoration.replace({
        widget: new ManagedImageWidget(line.from, image, editable),
        block: true,
      }));
    }
    return builder.finish();
  };
  type PreviewState = { decorations: DecorationSet; revealedFrom: number | null };
  return StateField.define<PreviewState>({
    create(state) { return { decorations: make(state, null), revealedFrom: null }; },
    update(value, transaction) {
      let revealedFrom = value.revealedFrom;
      const revealEffect = transaction.effects.find(effect => effect.is(revealManagedImageSource));
      if (!transaction.docChanged && !transaction.selection && !revealEffect) return value;
      if (revealEffect?.is(revealManagedImageSource)) revealedFrom = revealEffect.value;
      if (revealedFrom !== null && transaction.docChanged) revealedFrom = transaction.changes.mapPos(revealedFrom);
      if (revealedFrom !== null) {
        const line = transaction.state.doc.lineAt(revealedFrom);
        const remainsActive = transaction.state.selection.ranges.some(range => range.from <= line.to && range.to >= line.from);
        if (!remainsActive) revealedFrom = null;
      }
      return { decorations: make(transaction.state, revealedFrom), revealedFrom };
    },
    provide: field => EditorView.decorations.from(field, value => value.decorations),
  });
}

/** Standalone supported provider URLs become explicit-load blocks in Edit. */
export function jinSourceEmbedPreview(editable = true) {
  const make = (state: EditorState, revealedFrom: number | null): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    const codeRanges: Array<{ from: number; to: number }> = [];
    syntaxTree(state).iterate({
      enter(node) {
        if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'IndentedCode') {
          codeRanges.push({ from: node.from, to: node.to }); return false;
        }
      },
    });
    for (let number = 1; number <= state.doc.lines; number++) {
      const line = state.doc.line(number);
      if (codeRanges.some(range => range.from <= line.from && range.to >= line.to)) continue;
      const source = standaloneEmbedAtLine(state, number);
      if (!source || revealedFrom === line.from) continue;
      builder.add(line.from, line.to, Decoration.replace({ widget: new SourceEmbedWidget(line.from, source, editable), block: true }));
    }
    return builder.finish();
  };
  type PreviewState = { decorations: DecorationSet; revealedFrom: number | null };
  return StateField.define<PreviewState>({
    create(state) { return { decorations: make(state, null), revealedFrom: null }; },
    update(value, transaction) {
      let revealedFrom = value.revealedFrom;
      const effect = transaction.effects.find(item => item.is(revealSourceEmbedSource));
      if (!transaction.docChanged && !transaction.selection && !effect) return value;
      if (effect?.is(revealSourceEmbedSource)) revealedFrom = effect.value;
      if (revealedFrom !== null && transaction.docChanged) revealedFrom = transaction.changes.mapPos(revealedFrom);
      if (revealedFrom !== null) {
        const line = transaction.state.doc.lineAt(revealedFrom);
        const active = transaction.state.selection.ranges.some(range => range.from <= line.to && range.to >= line.from);
        if (!active) revealedFrom = null;
      }
      return { decorations: make(transaction.state, revealedFrom), revealedFrom };
    },
    provide: field => EditorView.decorations.from(field, value => value.decorations),
  });
}
function tableCells(line: string): string[] | null {
  if (!line.includes('|')) return null;
  const cells = line.trim().replace(/^\||\|$/g, '').split('|').map(value => value.trim());
  return cells.length > 1 ? cells : null;
}

function tableAlignments(separator: string): Array<TableAlignment | null> {
  return tableCells(separator)?.map((cell) => {
    const marker = cell.trim();
    const hasStart = marker.startsWith(':');
    const hasEnd = marker.endsWith(':');
    if (hasStart && hasEnd) return 'center';
    if (hasEnd) return 'right';
    if (hasStart) return 'left';
    return null;
  }) ?? [];
}

export function jinTablePreview() {
  const make = (state: EditorState): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>(); let lineNo = 1;
    while (lineNo < state.doc.lines) {
      const header = tableCells(state.doc.line(lineNo).text); const separator = state.doc.line(lineNo + 1);
      if (!header || !/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(separator.text)) { lineNo++; continue; }
      const rows = [header]; let endLine = lineNo + 1;
      while (endLine < state.doc.lines) { const row = tableCells(state.doc.line(endLine + 1).text); if (!row) break; rows.push(row); endLine++; }
      const first = state.doc.line(lineNo); const end = state.doc.line(endLine).to;
      const alignments = tableAlignments(separator.text);
      const active = state.selection.ranges.some((range) => range.from <= end && range.to >= first.from);
      if (!active) builder.add(first.from, end, Decoration.replace({
        widget: new TableWidget(first.from, rows, alignments),
        block: true,
      }));
      lineNo = endLine + 1;
    }
    return builder.finish();
  };
  // Replacing table line breaks is legal only from a StateField. ViewPlugin
  // decorations are intentionally constrained by CM6 and throw at runtime.
  return StateField.define<DecorationSet>({
    create: make,
    update(value, transaction) {
      return transaction.docChanged || transaction.selection ? make(transaction.state) : value;
    },
    provide: field => EditorView.decorations.from(field),
  });
}
