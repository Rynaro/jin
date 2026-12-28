// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  NOTES_CONTENT_REGRESSION_SPECIMEN,
  NOTES_CONTENT_SPECIMEN,
  NOTES_CONTENT_SYNTAX,
  NOTES_CONTENT_VERSION,
  notesContentModes,
} from '../design-system/notes-content';
import { renderMarkdownFragment } from '../lib/notes/markdown';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const tokenValue = (token: string) => read('../styles/tokens.css').match(new RegExp(token + ':\\s*([^;]+);'))?.[1].trim();

const V1_SIGNATURE = {
  version: '1',
  metrics: {
    prose: ['--notes-prose-size', '1.125rem'],
    proseLine: ['--notes-prose-line', '1.7'],
    h1: ['--notes-content-h1-size', '1.75rem'],
    h1Line: ['--notes-content-h1-line', '1.2143'],
    h2: ['--notes-content-h2-size', '1.375rem'],
    h2Line: ['--notes-content-h2-line', '1.2727'],
    h3: ['--notes-content-h3-size', '1.125rem'],
    h3Line: ['--notes-content-h3-line', '1.4444'],
    measure: ['--notes-prose-measure', '66ch'],
  },
  syntax: [
    'Paragraphs, soft breaks, and hard breaks',
    'Headings 1–6',
    'Emphasis, strong, strike, and inline code',
    'Ordered, unordered, nested, and task lists',
    'Quotes, rules, and fenced code',
    'Links, safe autolinks, and tables',
    'Managed images and approved media',
    'Raw HTML, CSS, scripts, forms, and SVG',
    'Math, Mermaid, footnotes, and wiki links',
  ],
} as const;

describe('Notes Content v1', () => {
  const styles = read('../styles/notes-content.css');
  const editor = read('../lib/notes/editor.ts');
  const controller = read('../controllers/notes_controller.ts');
  const guide = read('../design-system/guide.ts');
  const guideStyles = read('../styles/design-system.css');
  const browse = read('../styles/browse.css');

  it('gives edit, read, and history one explicit renderer contract', () => {
    expect(NOTES_CONTENT_VERSION).toBe(V1_SIGNATURE.version);
    expect(notesContentModes).toEqual(['edit', 'read', 'history']);
    expect(editor).toContain("'data-jin-notes-content-mode': 'edit'");
    expect(editor).toContain("applyNotesContentContract(readingWrapper, 'read')");
    expect(controller).toContain("applyNotesContentContract(this.historyPreviewTarget, 'history')");
  });

  it('pins version-one metrics to the actual token authority', () => {
    for (const [, [token, value]] of Object.entries(V1_SIGNATURE.metrics)) {
      expect(tokenValue(token)).toBe(value);
    }
  });

  it('keeps authored type, quotes, lists, code, and overflow under one owner', () => {
    for (const rule of ['.jin-notes-content h1', '.jin-notes-content blockquote', '.jin-notes-content pre', '.jin-notes-content .jin-table-scroll']) {
      expect(styles).toContain(rule);
    }
    expect(styles).toContain('--notes-content-h1-size');
    expect(styles).toContain('.contains-task-list > li:not(.task-list-item)');
    expect(styles).toContain('overflow: auto');
  });

  it('keeps list cues and tables readable without changing Markdown semantics', () => {
    for (const token of [
      '--notes-list-marker:', '--notes-list-active-wash:',
      '--notes-table-edge:', '--notes-table-header-wash:', '--notes-table-row-hover:',
    ]) expect(read('../styles/tokens.css')).toContain(token);
    expect(styles).toContain('.cm-list-line--active');
    expect(styles).toContain('.cm-list-marker--active');
    expect(styles).toContain('.cm-table-widget table');
    expect(styles).toContain('border-collapse: separate');
    expect(styles).toContain('tbody tr:hover');
  });

  it('does not let browse.css reclaim authored prose ownership', () => {
    for (const legacyRule of [
      /\.cm-reading-wrapper\s+:is\(h1, h2, h3\)/,
      /\.cm-reading-wrapper\s+blockquote\s*\{/,
      /\.cm-reading-wrapper\s+p\s*,/,
      /\.cm-reading-wrapper\s+:is\(code, pre\)/,
    ]) expect(browse).not.toMatch(legacyRule);
    expect(browse).not.toMatch(/\.notes-detail-pane \.cm-reading-wrapper\s*\{\s*font-size:/);
    expect(browse).not.toMatch(/\.notes-detail-pane \.cm-content\s*\{[^}]*font-family:/);
    expect(guideStyles).toContain('.ds-notes-content .jin-notes-content { margin-inline: auto; max-inline-size: var(--notes-prose-measure); }');
    expect(guideStyles).not.toMatch(/\.ds-notes-content \.jin-notes-content :is\(h1,h2,h3,h4,h5,h6\)/);
  });

  it('renders every promised v1 syntax shape through the production sanitizer', () => {
    const root = document.createElement('div');
    root.append(renderMarkdownFragment(NOTES_CONTENT_REGRESSION_SPECIMEN));
    for (const selector of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 's', 'code', 'blockquote', 'ol', 'ul', '.task-list-item', 'table', 'pre', 'a.jin-plain-link', 'hr']) {
      expect(root.querySelector(selector), selector).not.toBeNull();
    }
    expect(root.textContent).toContain('<div>literal raw HTML</div>');
    expect(root.querySelector('script, style, form, svg, math, iframe')).toBeNull();
    expect(root.querySelector('[href^="javascript:"]')).toBeNull();

    const hash = 'a'.repeat(64);
    const managed = document.createElement('div');
    managed.append(renderMarkdownFragment(`![Managed map](jin-asset://sha256/${hash})`));
    expect(managed.querySelector('.jin-asset-placeholder')).not.toBeNull();

    const external = document.createElement('div');
    external.append(renderMarkdownFragment('![External sunrise](https://example.org/sunrise.png)'));
    expect(external.querySelector('.jin-external-image')).not.toBeNull();
  });

  it('keeps GFM table alignment semantic in the rendered contract', () => {
    const root = document.createElement('div');
    root.append(renderMarkdownFragment('| Item | Amount |\n| :--- | ---: |\n| Tea | 42 |'));
    expect(root.querySelector('th[align="left"], td[align="left"]')).not.toBeNull();
    expect(root.querySelector('th[align="right"], td[align="right"]')).not.toBeNull();
    expect(styles).toContain("[align='right'] { text-align: right; }");
  });

  it('ties the v1 profile, public specimen, and guide to the production renderer', () => {
    expect(NOTES_CONTENT_SPECIMEN).toContain('Sunrise at the bridge');
    expect(NOTES_CONTENT_REGRESSION_SPECIMEN).toContain('###### Index');
    expect(NOTES_CONTENT_SYNTAX.map(([syntax]) => syntax)).toEqual(V1_SIGNATURE.syntax);
    expect(guide).toContain('renderMarkdownFragment(NOTES_CONTENT_SPECIMEN)');
    expect(guide).toContain('notesContentRows()');
    expect(guide).toContain('Read · Serif · Comfortable');
    expect(guide).toContain("'notes-content'");
  });
});
