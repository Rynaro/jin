// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { hasSimpleEventDescriptionMarkup, renderSafeEventDescription } from '../lib/events/rich_description';

function rendered(source: string): HTMLDivElement {
  const host = document.createElement('div');
  host.append(renderSafeEventDescription(source));
  return host;
}

describe('safe event description presentation', () => {
  it('keeps the small readable provider formatting set', () => {
    const host = rendered('<p>Hello <strong>Jin</strong><br><em>calmly</em></p><ul><li>One</li><li>Two</li></ul>');
    expect(host.querySelector('p')?.textContent).toBe('Hello Jincalmly');
    expect(host.querySelector('strong')?.textContent).toBe('Jin');
    expect(host.querySelector('em')?.textContent).toBe('calmly');
    expect(host.querySelector('br')).not.toBeNull();
    expect([...host.querySelectorAll('li')].map(node => node.textContent)).toEqual(['One', 'Two']);
  });

  it('unwraps common provider containers while preserving inert text', () => {
    const host = rendered('<html><body><div>Bring <a href="https://example.test">questions</a>.</div><font>Thanks</font></body></html>');
    expect(host.textContent).toBe('Bring questions.Thanks');
    expect(host.querySelector('a, font, div, html, body')).toBeNull();
  });

  it('retains plain text and literal angle brackets', () => {
    const host = rendered('Hello <Jane> and x < y\nSecond line');
    expect(host.textContent).toBe('Hello <Jane> and x < y\nSecond line');
  });

  it('marks only recognized provider markup as rich text', () => {
    expect(hasSimpleEventDescriptionMarkup('<div>Wrapped</div>')).toBe(true);
    expect(hasSimpleEventDescriptionMarkup('Hello <Jane> and x < y')).toBe(false);
  });
});
