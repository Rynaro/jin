// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { history, undo } from '@codemirror/commands';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { composedLinkPaste, linkAtPosition, toggleLinkCard } from '../lib/notes/editor';
import { buildLivePreviewDecorations, InlineLinkControlsWidget, jinSourceEmbedPreview, LinkCardWidget } from '../lib/notes/livePreview';
import { renderMarkdownFragment } from '../lib/notes/markdown';
import { formatEmbedSource, parseEmbedSource } from '../lib/notes/embedSource';
import { cachedNoteLinkPreview, consumeRequestedCardPreview, requestNextCardPreview } from '../lib/notes/linkPreview';

const state = (doc: string, anchor: number, head = anchor) => {
  const value = EditorState.create({ doc, selection: { anchor, head }, extensions: [markdown({ base: markdownLanguage }), history()] });
  ensureSyntaxTree(value, value.doc.length, 5000);
  return value;
};

describe('Notes link composition', () => {
  it('keeps a bare provider URL as text until a writer promotes it', () => {
    expect(parseEmbedSource('https://youtu.be/dQw4w9WgXcQ')).toBeNull();
    expect(parseEmbedSource('[Interview](https://youtu.be/dQw4w9WgXcQ)')).toBeNull();
    expect(parseEmbedSource('[Interview](https://youtu.be/dQw4w9WgXcQ "jin-card")')).not.toBeNull();
    expect(parseEmbedSource('HTTPS://youtu.be/dQw4w9WgXcQ')).toBeNull();
  });

  it('keeps a loaded standalone player mounted when only its layout metadata changes', () => {
    const host = document.createElement('div'); document.body.append(host);
    const doc = '[https://youtu.be/dQw4w9WgXcQ](https://youtu.be/dQw4w9WgXcQ "jin-card")';
    const view = new EditorView({ parent: host, state: EditorState.create({ doc, extensions: [jinSourceEmbedPreview(true)] }) });
    const load = host.querySelector<HTMLButtonElement>('.cm-source-embed-widget__load')!;
    load.click();
    const frame = host.querySelector('iframe')!;
    const next = '[https://youtu.be/dQw4w9WgXcQ](https://youtu.be/dQw4w9WgXcQ "jin-card | jin-embed:size=small;align=left")';
    view.dispatch({ changes: { from: 0, to: doc.length, insert: next } });
    expect(host.querySelector('iframe')).toBe(frame);
    expect(host.querySelector<HTMLElement>('.cm-source-embed-widget')?.dataset.embedSize).toBe('small');
    const replacement = '[https://youtu.be/9bZkp7q19f0](https://youtu.be/9bZkp7q19f0 "jin-card")';
    view.dispatch({ changes: { from: 0, to: next.length, insert: replacement } });
    expect(host.querySelector('iframe')).toBeNull();
    view.destroy(); host.remove();
  });

  it('retains a custom direct-map title and one frame through reloads in Edit', () => {
    const host = document.createElement('div'); document.body.append(host);
    const doc = '[Parque Ibirapuera](https://www.google.com/maps/place/Ibirapuera "jin-card | jin-title")';
    const view = new EditorView({ parent: host, state: EditorState.create({ doc, extensions: [jinSourceEmbedPreview(true)] }) });
    const load = host.querySelector<HTMLButtonElement>('.cm-source-embed-widget__load')!;
    load.click(); load.click();
    const widget = host.querySelector('.cm-source-embed-widget')!;
    expect(widget.querySelector('figcaption')?.textContent).toBe('Parque Ibirapuera');
    expect(widget.querySelectorAll('iframe')).toHaveLength(1);
    expect(widget.querySelector<HTMLButtonElement>('[data-cm-link-open]')?.getAttribute('aria-label')).toBe('Open in Google Maps');
    view.destroy(); host.remove();
  });

  it('round-trips a custom embed title without changing its destination, tooltip, or layout', () => {
    const source = parseEmbedSource('[Museum](https://www.google.com/maps/place/Ibirapuera "author tooltip | jin-card | jin-embed:size=small;align=left")')!;
    const renamed = formatEmbedSource(source, { size: source.presentation.size, align: source.presentation.align }, { label: 'Parque [Sul] — *Entrada*\\ Norte', customTitle: true });
    expect(renamed).toBe('[Parque \\[Sul\\] — \\*Entrada\\*\\\\ Norte](https://www.google.com/maps/place/Ibirapuera "author tooltip | jin-card | jin-title | jin-embed:size=small;align=left")');
    const parsed = parseEmbedSource(renamed)!;
    expect(parsed.label).toBe('Parque [Sul] — *Entrada*\\ Norte');
    expect(parsed.href).toBe('https://www.google.com/maps/place/Ibirapuera');
    expect(parsed.presentation.authoredTitle).toBe('author tooltip');
    expect(parsed.presentation.hasCustomTitle).toBe(true);
    expect(formatEmbedSource(parsed, { size: parsed.presentation.size, align: parsed.presentation.align })).toBe(renamed);
  });

  it('uses an explicit map title in Reading without allowing cached metadata to replace it', () => {
    const fragment = renderMarkdownFragment('[Parque \\[Sul\\] — \\*Entrada\\*](https://www.google.com/maps/place/Ibirapuera "jin-card | jin-title")');
    expect(fragment.querySelector('.jin-source-embed figcaption')?.textContent).toBe('Parque [Sul] — *Entrada*');
    expect(fragment.querySelector<HTMLButtonElement>('.jin-source-embed__load')?.getAttribute('aria-label')).toContain('Parque [Sul] — *Entrada*');
  });

  it('keeps escaped literal custom-title punctuation inside a live card', () => {
    const doc = 'Before\n\n[Parque \\[Sul\\] — \\*Entrada\\*](https://maps.app.goo.gl/example "jin-card | jin-title")';
    const value = state(doc, 0);
    let cards = 0;
    buildLivePreviewDecorations(value).between(0, doc.length, (_from, _to, value) => {
      if (value.spec.widget instanceof LinkCardWidget) cards++;
    });
    expect(cards).toBe(1);
  });

  it('lets the source-embed field exclusively own promoted provider cards', () => {
    const sources = [
      '[clip](https://youtu.be/dQw4w9WgXcQ "jin-card | jin-embed:size=small;align=left")',
    ];
    for (const doc of sources) {
      for (const cursor of [0, doc.length]) {
        let generic = 0;
        buildLivePreviewDecorations(state(doc, cursor)).between(0, doc.length, (_from, _to, value) => {
          if (value.spec.widget instanceof InlineLinkControlsWidget) generic++;
        });
        expect(generic).toBe(0);
        const host = document.createElement('div'); document.body.append(host);
        const view = new EditorView({ parent: host, state: EditorState.create({ doc, selection: { anchor: cursor }, extensions: [jinSourceEmbedPreview(true)] }) });
        expect(host.querySelectorAll('.cm-source-embed-widget')).toHaveLength(1);
        view.destroy(); host.remove();
      }
    }
  });

  it('does not promote a URL embedded in a prose paragraph and supports standalone HTTPS images', () => {
    const host = document.createElement('div'); document.body.append(host);
    const prose = 'lead line\nhttps://youtu.be/dQw4w9WgXcQ\nnext';
    const view = new EditorView({ parent: host, state: EditorState.create({ doc: prose, extensions: [jinSourceEmbedPreview(true)] }) });
    expect(host.querySelector('.cm-source-embed-widget')).toBeNull();
    view.destroy(); host.replaceChildren();
    const image = parseEmbedSource('![Diagram](https://example.com/diagram.png)')!;
    expect(image.mediaKind).toBe('image');
    const imageView = new EditorView({ parent: host, state: EditorState.create({ doc: '![Diagram](https://example.com/diagram.png)', extensions: [jinSourceEmbedPreview(true)] }) });
    expect(host.querySelector('.cm-source-embed-widget__load')).not.toBeNull();
    imageView.destroy(); host.remove();
  });
  it('pastes one safe URL over selected prose as one undoable inline link', () => {
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state('A [plan] draft', 2, 8) });
    const paste = composedLinkPaste(view.state, 'https://example.com/a?x=1&y=2')!;
    expect(paste.insert).toBe('[\\[plan\\]](https://example.com/a?x=1&y=2)');
    view.dispatch({ changes: paste, annotations: Transaction.userEvent.of('input.paste') });
    expect(view.state.doc.toString()).toContain('https://example.com/a?x=1&y=2');
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('A [plan] draft');
    view.destroy(); host.remove();
  });

  it('pastes a standalone URL as readable text until the writer promotes it', () => {
    const value = state('', 0);
    expect(composedLinkPaste(value, 'https://maps.app.goo.gl/ExampleShare')).toEqual({
      from: 0,
      to: 0,
      insert: 'https://maps.app.goo.gl/ExampleShare',
    });
    expect(composedLinkPaste(value, 'https://example.com/a_(b)')?.insert).toBe('https://example.com/a_(b)');
  });

  it('resolves ordinary URLs for selection and command-click while excluding code', () => {
    const plain = 'Read https://example.com/path today';
    expect(linkAtPosition(state(plain, 8), plain.indexOf('/path'))).toBe('https://example.com/path');
    const code = '`https://example.com/path`';
    expect(linkAtPosition(state(code, 3), 5)).toBeNull();
  });

  it('marks only an explicit card promotion for its next mounted occurrence', () => {
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state('https://example.com/one', 0) });
    const href = 'https://example.com/one';
    expect(consumeRequestedCardPreview(view, 0, href)).toBe(false);
    requestNextCardPreview(view, 0, href);
    expect(consumeRequestedCardPreview(view, 0, href)).toBe(true);
    expect(consumeRequestedCardPreview(view, 0, href)).toBe(false);
    view.destroy(); host.remove();
  });

  it('ignores malformed persisted preview cache entries', () => {
    localStorage.setItem('jin.notes.link-previews.v1', JSON.stringify({
      'https://example.com': { title: 'Example', imageDataUrl: 'javascript:alert(1)', resolvedUrl: 'https://example.com', cachedAt: 1 },
    }));
    expect(cachedNoteLinkPreview('https://example.com')).toBeNull();
    localStorage.removeItem('jin.notes.link-previews.v1');
  });

  it('keeps a URL on an empty paragraph as text until explicitly promoted', () => {
    const current = state('Before\n\nAfter', 7);
    expect(composedLinkPaste(current, 'https://example.com/path')?.insert)
      .toBe('https://example.com/path');
    const markup = renderMarkdownFragment('https://example.com');
    expect(markup.querySelector('.jin-link-card')).toBeNull();
    expect(markup.querySelector('a')?.textContent).toBe('https://example.com');
  });

  it('leaves code, multiline, unsafe, and multi-selection paste unchanged', () => {
    expect(composedLinkPaste(state('```\n\n```', 4), 'https://example.com')).toBeNull();
    expect(composedLinkPaste(state('a `code` b', 0, 10), 'https://example.com')).toBeNull();
    expect(composedLinkPaste(state('text', 2), 'https://example.com\nmore')).toBeNull();
    expect(composedLinkPaste(state('', 0), 'mailto:person@example.com')).toBeNull();
    const multi = EditorState.create({ doc: 'one two', selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(4)]), extensions: [markdown({ base: markdownLanguage })] });
    expect(composedLinkPaste(multi, 'https://example.com')).toBeNull();
  });

  it('edits a focused card with Enter without inserting a newline', () => {
    const doc = '[Project](https://example.com "jin-card")';
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state(doc, doc.length) });
    const widget = new LinkCardWidget('Project', 'https://example.com', 0).toDOM(view);
    host.append(widget);
    const edit = widget.querySelector<HTMLButtonElement>('.cm-link-card-widget__edit')!;
    edit.focus();
    const enter = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' });
    edit.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(view.state.selection.main.head).toBe(1);
    expect(view.state.doc.toString()).toBe(doc);
    view.destroy(); host.remove();
  });

  it('keeps card actions on demand with exact occurrence metadata', () => {
    const doc = '[One](https://example.com/one "jin-card")\n[Two](https://example.com/two "jin-card")';
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state(doc, doc.length) });
    const widget = new LinkCardWidget('Two', 'https://example.com/two', 43).toDOM(view);
    host.append(widget);
    expect(widget.querySelector('.cm-note-content-controls')).not.toBeNull();
    expect(widget.querySelector<HTMLButtonElement>('[data-cm-link-open]')?.dataset.cmLinkFocus).toBe('43');
    expect(widget.querySelector<HTMLButtonElement>('[data-cm-link-open]')?.textContent).toContain('Open in browser');
    expect(widget.querySelector<HTMLButtonElement>('.cm-link-card-widget__source')?.dataset.cmLinkFocus).toBe('43');
    view.destroy(); host.remove();
  });

  it('keeps a card mounted through pointer press then loads one cached map frame', async () => {
    const href = 'https://maps.app.goo.gl/example';
    localStorage.setItem('jin.notes.link-previews.v1', JSON.stringify({
      [href]: { title: 'Museum', imageDataUrl: null, resolvedUrl: 'https://www.google.com/maps/place/Museum/@-8.7,115.1,17z', cachedAt: Date.now() },
    }));
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state(`[Museum](${href} "jin-card")`, 0) });
    const widget = new LinkCardWidget('Museum', href, 0).toDOM(view);
    view.dom.append(widget);
    const load = widget.querySelector<HTMLButtonElement>('.cm-link-card-widget__preview-action')!;
    load.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    expect(widget.isConnected).toBe(true);
    load.click();
    await Promise.resolve();
    load.click();
    await Promise.resolve();
    expect(widget.querySelectorAll('.jin-link-card__map')).toHaveLength(1);
    expect(load.textContent).toContain('Reload map');
    expect(view.state.doc.toString()).toBe(`[Museum](${href} "jin-card")`);
    view.destroy(); host.remove();
    localStorage.removeItem('jin.notes.link-previews.v1');
  });

  it('renames one card with a parenthesized destination without rewriting its tooltip', () => {
    const doc = '[Wiki](https://en.wikipedia.org/wiki/A_(B) "author tooltip | jin-card")';
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state(doc, 0) });
    const widget = new LinkCardWidget('Wiki', 'https://en.wikipedia.org/wiki/A_(B)', 0).toDOM(view);
    host.append(widget);
    const rename = Array.from(widget.querySelectorAll<HTMLButtonElement>('button')).find(button => button.getAttribute('aria-label') === 'Rename title')!;
    rename.click();
    const input = widget.querySelector<HTMLInputElement>('.cm-note-title-editor input')!;
    input.value = 'Wiki [South]';
    widget.querySelector<HTMLFormElement>('.cm-note-title-editor')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(view.state.doc.toString()).toBe('[Wiki \\[South\\]](https://en.wikipedia.org/wiki/A_(B) "author tooltip | jin-card | jin-title")');
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(doc);
    view.destroy(); host.remove();
  });

  it('mounts one compact, occurrence-local inline disclosure and disables lossy titled conversion', () => {
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state('First [same](https://example.org) then [same](https://example.org "author title")', 0) });
    const first = new InlineLinkControlsWidget(6, 'https://example.org', 'same').toDOM();
    const titled = new InlineLinkControlsWidget(39, 'https://example.org', 'same', false).toDOM();
    host.append(first, titled);
    first.querySelector('summary')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(first.querySelectorAll('[data-cm-inline-link-control]')).toHaveLength(3);
    expect(first.querySelector<HTMLButtonElement>('[data-cm-link-open]')?.dataset.cmLinkFocus).toBe('6');
    expect(titled.querySelector<HTMLButtonElement>('[data-cm-inline-link-control="card"]')?.disabled).toBe(true);
    view.destroy(); host.remove();
  });

  it('converts one mounted Markdown occurrence to a card and undo restores it', () => {
    const doc = 'Before [guide](https://example.org/a_(b)) after';
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state(doc, 0) });
    expect(toggleLinkCard(view, doc.indexOf('[guide]'))).toBe(true);
    expect(view.state.doc.toString()).toBe('Before \n\n[guide](https://example.org/a_(b) "jin-card")\n\n after');
    expect(undo(view)).toBe(true); expect(view.state.doc.toString()).toBe(doc);
    view.destroy(); host.remove();
  });

  it('removes only the jin-card title from a standalone card', () => {
    const doc = 'Before\n\n[guide](https://example.org "jin-card")\n\nAfter';
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state(doc, 10) });
    expect(toggleLinkCard(view, doc.indexOf('[guide]'))).toBe(true);
    expect(view.state.doc.toString()).toBe('Before\n\n[guide](https://example.org)\n\nAfter');
    view.destroy(); host.remove();
  });

  it('returns an older host-labelled card to its complete inline URL', () => {
    const doc = '[claude.com](https://claude.com/pricing "jin-card")';
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state(doc, 0) });
    expect(toggleLinkCard(view, 1)).toBe(true);
    expect(view.state.doc.toString()).toBe('https://claude.com/pricing');
    view.destroy(); host.remove();
  });

  it('preserves an authored parenthesized title when a card returns inline', () => {
    const doc = '[guide](https://example.org (author title | jin-card))';
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state(doc, 0) });
    expect(toggleLinkCard(view, 0)).toBe(true);
    expect(view.state.doc.toString()).toBe('[guide](https://example.org (author title))');
    view.destroy(); host.remove();
  });

  it('promotes a titled top-level link without discarding its title bytes', () => {
    const doc = '[guide](https://example.org (author title))';
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state(doc, 0) });
    expect(toggleLinkCard(view, 0)).toBe(true);
    expect(view.state.doc.toString()).toBe('[guide](https://example.org (author title | jin-card))\n');
    view.destroy(); host.remove();
  });

  it('keeps card promotion disabled in headings, list items, tables, and autolinks', () => {
    for (const doc of ['# [guide](https://example.org)', '- [guide](https://example.org)', '| x |\n|---|\n| [guide](https://example.org) |', '<https://example.org>']) {
      const host = document.createElement('div'); document.body.append(host);
      const view = new EditorView({ parent: host, state: state(doc, 0) });
      expect(toggleLinkCard(view, doc.indexOf('https://example.org'))).toBe(false);
      expect(view.state.doc.toString()).toBe(doc);
      view.destroy(); host.remove();
    }
  });

  it('keeps Open and Edit available while card promotion is disabled in structured text', () => {
    const doc = '- [guide](https://example.org)';
    const decorations = buildLivePreviewDecorations(state(doc, 0)); let control: InlineLinkControlsWidget | null = null;
    decorations.between(0, doc.length, (_from, _to, value) => { if (value.spec.widget instanceof InlineLinkControlsWidget) control = value.spec.widget; });
    expect(control).not.toBeNull(); expect(control!.canShowAsCard).toBe(false);
  });

  it('keeps an active terminal card raw with one Show inline action and no duplicate URL control', () => {
    const doc = '[Project](https://example.org "jin-card")';
    const decorations = buildLivePreviewDecorations(state(doc, 1)); let controls: InlineLinkControlsWidget[] = []; let replacements = 0;
    decorations.between(0, doc.length, (from, to, value) => {
      if (value.spec.widget instanceof InlineLinkControlsWidget) controls.push(value.spec.widget);
      if (from !== to && value.spec.widget) replacements++;
    });
    expect(controls).toHaveLength(1); expect(controls[0].card).toBe(true); expect(replacements).toBe(0);
  });

  it('promotes an EOF URL into a visible card and toggles its occurrence back with one undo', () => {
    const doc = 'https://example.org/guide'; const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state(doc, 0) });
    expect(toggleLinkCard(view, 0)).toBe(true);
    expect(view.state.doc.toString()).toBe('[https://example.org/guide](https://example.org/guide "jin-card")\n');
    expect(buildLivePreviewDecorations(view.state).size).toBeGreaterThan(0);
    expect(undo(view)).toBe(true); expect(view.state.doc.toString()).toBe(doc);
    expect(toggleLinkCard(view, 0)).toBe(true);
    expect(toggleLinkCard(view, 0)).toBe(true);
    expect(view.state.doc.toString()).toBe('[https://example.org/guide](https://example.org/guide)\n');
    view.destroy(); host.remove();
  });

  it('promotes before an existing paragraph and moves selection off the rendered card', () => {
    const doc = 'https://example.org/guide\n\nNext paragraph';
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state(doc, 0) });
    expect(toggleLinkCard(view, 0)).toBe(true);
    const expected = '[https://example.org/guide](https://example.org/guide "jin-card")\n\nNext paragraph';
    expect(view.state.doc.toString()).toBe(expected);
    expect(view.state.selection.main.head).toBe(expected.indexOf('\n') + 1);
    expect(buildLivePreviewDecorations(view.state).size).toBeGreaterThan(0);
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(doc);
    view.destroy(); host.remove();
  });

  it('adds controls for bare prose URLs but not code', () => {
    const prose = state('Read https://example.org/x now', 0); let controls = 0;
    buildLivePreviewDecorations(prose).between(0, prose.doc.length, (_from, _to, value) => { if (value.spec.widget instanceof InlineLinkControlsWidget) controls++; });
    expect(controls).toBe(1);
    expect(buildLivePreviewDecorations(state('`https://example.org/x`', 0)).size).toBe(0);
  });

  it('converts only the second bare URL and undo restores original bytes', () => {
    const doc = 'Keep https://one.example/x and https://two.example/a_(b) here';
    const host = document.createElement('div'); document.body.append(host);
    const view = new EditorView({ parent: host, state: state(doc, 0) });
    expect(toggleLinkCard(view, doc.lastIndexOf('https://two.example'))).toBe(true);
    expect(view.state.doc.toString()).toBe('Keep https://one.example/x and \n\n[https://two.example/a_(b)](https://two.example/a_(b) "jin-card")\n\n here');
    expect(undo(view)).toBe(true); expect(view.state.doc.toString()).toBe(doc);
    view.destroy(); host.remove();
  });
});
