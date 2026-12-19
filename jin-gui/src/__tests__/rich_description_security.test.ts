// @vitest-environment jsdom
/**
 * Adversarial coverage for the narrow provider-description renderer.
 *
 * This renderer intentionally supports only a handful of reading elements.
 * Provider input must never become an active DOM node, preserve source
 * attributes, or initiate a browser request after the fragment is mounted.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderSafeEventDescription } from '../lib/events/rich_description';

function mount(source: string): HTMLElement {
  const root = document.createElement('div');
  root.append(renderSafeEventDescription(source));
  document.body.append(root);
  return root;
}

function assertStrictlyInert(root: HTMLElement): void {
  expect(root.querySelectorAll(
    'script, style, iframe, object, embed, svg, math, template, img, picture, source, audio, video, canvas, link, meta, base, form, input, button, select, textarea, a, [href], [src], [srcset], [style], [id], [name], [class*="provider"]',
  )).toHaveLength(0);

  for (const element of Array.from(root.querySelectorAll<HTMLElement>('*'))) {
    if (element.tagName === 'BR') {
      expect(Array.from(element.attributes)).toHaveLength(0);
    } else {
      expect(Array.from(element.attributes)).toHaveLength(1);
      expect(element.getAttribute('class')).toMatch(/^event-rich-description__/);
    }
    expect(Array.from(element.attributes).some(attribute => attribute.name.toLowerCase().startsWith('on'))).toBe(false);
  }
}

beforeEach(() => {
  document.body.replaceChildren();
  delete (window as Record<string, unknown>).__inviteXss;
});

afterEach(() => vi.restoreAllMocks());

describe('renderSafeEventDescription security boundary', () => {
  it('builds fresh allowlisted reading nodes for simple provider markup', () => {
    const root = mount('<p>Bring <strong>questions</strong> and <em>ideas</em>.</p><ul><li>First</li><li>Second<br>line</li></ul>');

    expect(root.querySelectorAll('p, strong, em, ul, li, br')).toHaveLength(7);
    expect(root.textContent).toContain('Bring questions and ideas.');
    expect(root.textContent).toContain('Secondline');
    assertStrictlyInert(root);
  });

  it('unwraps harmless provider wrappers and inline text tags without retaining their attributes', () => {
    const root = mount('<div class="mailer"><span data-source="calendar">A <font color="red">note</font> from <a href="https://example.test">the organizer</a>.</span></div>');

    expect(root.textContent).toBe('A note from the organizer.');
    expect(root.querySelectorAll('div, span, font, a')).toHaveLength(0);
    assertStrictlyInert(root);
  });

  it('drops unsafe subtrees entirely and never fires provider event handlers', () => {
    const root = mount([
      '<p>Safe before</p>',
      '<script>window.__inviteXss = true</script>',
      '<style>body { display: none }</style>',
      '<iframe src="https://attacker.test">frame copy</iframe>',
      '<svg onload="window.__inviteXss = true"><text>svg copy</text></svg>',
      '<p onclick="window.__inviteXss = true">Safe after</p>',
    ].join(''));

    expect(root.textContent).toBe('Safe beforeSafe after');
    expect((window as Record<string, unknown>).__inviteXss).toBeUndefined();
    assertStrictlyInert(root);
  });

  it('does not preserve media, URL, form, or custom-element content', () => {
    const root = mount([
      '<img src="https://attacker.test/pixel.png" onerror="window.__inviteXss = true">',
      '<video src="https://attacker.test/movie"><source src="https://attacker.test/movie.mp4"></video>',
      '<form action="https://attacker.test"><input value="secret"><button>Send</button></form>',
      '<provider-card data-url="https://attacker.test">surprise</provider-card>',
      '<p>Still readable</p>',
    ].join(''));

    expect(root.textContent).toBe('Still readable');
    expect((window as Record<string, unknown>).__inviteXss).toBeUndefined();
    assertStrictlyInert(root);
  });

  it('keeps encoded markup as text rather than resurrecting a provider element', () => {
    const root = mount('<p>&lt;img src=x onerror=window.__inviteXss=true&gt; &amp; &lt;script&gt;bad&lt;/script&gt;</p>');

    expect(root.textContent).toBe('<img src=x onerror=window.__inviteXss=true> & <script>bad</script>');
    expect(root.querySelectorAll('img, script')).toHaveLength(0);
    expect((window as Record<string, unknown>).__inviteXss).toBeUndefined();
    assertStrictlyInert(root);
  });

  it('remains inert and bounded for malformed and deeply nested provider input', () => {
    const source = `${'<div>'.repeat(80)}<p>Visible <strong>copy</strong><script>window.__inviteXss = true</script>`;
    const root = mount(source);

    expect(root.textContent).toContain('Visible copy');
    expect(root.querySelectorAll('*').length).toBeLessThanOrEqual(32);
    expect((window as Record<string, unknown>).__inviteXss).toBeUndefined();
    assertStrictlyInert(root);
  });

  it('does not turn a long malformed angle-delimiter run into markup or lose the safe tail', () => {
    const malformed = '<'.repeat(12_000);
    const root = mount(`${malformed}<p>Safe tail</p><script>window.__inviteXss = true</script>`);

    expect(root.textContent).toContain('Safe tail');
    expect(root.querySelectorAll('*').length).toBeLessThanOrEqual(1);
    expect((window as Record<string, unknown>).__inviteXss).toBeUndefined();
    assertStrictlyInert(root);
  });
});
