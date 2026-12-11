// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const indexHtml = readFileSync('index.html', 'utf8');

describe('static ordinary checkbox markup', () => {
  it('uses the shared checkbox structure outside genuine switches', () => {
    document.body.innerHTML = indexHtml;
    const ordinary = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
      .filter(input => !input.closest('.jin-switch'));

    expect(ordinary.length).toBeGreaterThan(0);
    for (const input of ordinary) {
      const label = input.closest('label.jin-checkbox');
      expect(label, `${input.outerHTML} must use .jin-checkbox`).not.toBeNull();
      expect(input.nextElementSibling?.classList.contains('jin-checkbox__mark')).toBe(true);
    }
  });

  it('calls the Notifications preference calendar invitations', () => {
    expect(indexHtml).toContain('Show calendar invitations in Jin');
    expect(indexHtml).not.toMatch(/Show meeting invitations in Jin/i);
  });
});
