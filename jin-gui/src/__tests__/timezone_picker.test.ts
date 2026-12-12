// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import TIMEZONE_CATALOG from '../lib/timezones/catalog.json';
import { enhanceTimezonePicker } from '../lib/timezones/picker';

function setup(value = ''): HTMLInputElement {
  document.body.innerHTML = '<label for="tz">Time zone</label><input id="tz" class="form-input">';
  const input = document.querySelector<HTMLInputElement>('#tz')!;
  input.value = value;
  enhanceTimezonePicker(input);
  return input;
}

describe('timezone picker', () => {
  it('bundles exactly Jin core’s complete timezone catalog with aliases', () => {
    expect(TIMEZONE_CATALOG).toHaveLength(597);
    expect(new Set(TIMEZONE_CATALOG)).toHaveLength(597);
    expect(TIMEZONE_CATALOG).toEqual(expect.arrayContaining(['UTC', 'America/Denver', 'America/Phoenix', 'Asia/Kathmandu', 'US/Mountain']));
  });

  it('browses every zone without filtering a saved value and creates one field when enhanced twice', () => {
    const input = setup('UTC');
    enhanceTimezonePicker(input);
    input.focus();
    expect(input.closest('.timezone-picker')).not.toBeNull();
    expect(document.querySelectorAll('.timezone-picker')).toHaveLength(1);
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(597);
    expect(input.getAttribute('aria-activedescendant')).toContain('-option-0');
  });

  it('finds cities with or without separators or accents and preserves raw input until a choice is made', () => {
    const input = setup();
    input.value = 'Denver'; input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
    expect(document.querySelector('[role="option"]')?.textContent).toBe('America/Denver');
    input.value = 'Sao Paulo'; input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.querySelector('[role="option"]')?.textContent).toBe('America/Sao_Paulo');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(input.value).toBe('America/Sao_Paulo');
    input.value = 'America/Denver'; input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector<HTMLButtonElement>('[role="option"]')!.click();
    expect(input.value).toBe('America/Denver');
  });

  it('does not change a focused current value on Enter until an exact match or arrow navigation is chosen', () => {
    const input = setup('UTC');
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(input.value).toBe('UTC');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(document.querySelector('.timezone-picker__option.is-active')).not.toBeNull();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(input.value).not.toBe('UTC');
  });

  it('lets the Browse button open and close the full list without changing the input', () => {
    const input = setup('UTC');
    const browse = document.querySelector<HTMLButtonElement>('.timezone-picker__toggle')!;
    browse.click();
    expect(input.getAttribute('aria-expanded')).toBe('true');
    browse.click();
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(input.value).toBe('UTC');
  });

  it('opens upward with an available-height cap when the field is near the viewport bottom', () => {
    const input = setup('UTC');
    const root = input.closest<HTMLElement>('.timezone-picker')!;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({ top: 700, bottom: 740 } as DOMRect);
    input.focus();
    const list = Array.from(document.querySelectorAll<HTMLElement>('.timezone-picker__list')).at(-1)!;
    expect(list.dataset.placement).toBe('top');
    expect(parseFloat(list.style.maxHeight)).toBeLessThanOrEqual(288);
  });

  it('moves a detached picker portal into its dialog when the dialog is attached and opened', () => {
    const dialog = document.createElement('dialog');
    const input = document.createElement('input');
    input.id = 'dialog-tz';
    enhanceTimezonePicker(input);
    const list = document.querySelector<HTMLElement>('#dialog-tz-options')!;
    expect(list.parentElement).toBe(document.body);

    dialog.append(input.closest('.timezone-picker')!);
    document.body.append(dialog);
    input.focus();

    expect(list.parentElement).toBe(dialog);
    expect(input.getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps rendered options while arrow navigation changes the active choice', () => {
    const input = setup('UTC');
    input.focus();
    const first = document.querySelector<HTMLElement>('[role="option"]')!;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(document.querySelector('[role="option"]')).toBe(first);
  });

  it('keeps the popup open while its own list is scrolled but closes on viewport scroll', () => {
    const input = setup('UTC');
    input.focus();
    const list = Array.from(document.querySelectorAll<HTMLElement>('.timezone-picker__list')).at(-1)!;
    list.dispatchEvent(new Event('scroll'));
    expect(input.getAttribute('aria-expanded')).toBe('true');
    window.dispatchEvent(new Event('scroll'));
    expect(input.getAttribute('aria-expanded')).toBe('false');
  });

  it('restores the prior TZID on Escape while leaving manual text intact on blur', async () => {
    const input = setup('America/Denver');
    input.focus();
    input.value = 'Kathmandu'; input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(input.value).toBe('America/Denver');
    input.focus();
    input.value = 'A custom TZID'; input.dispatchEvent(new Event('input', { bubbles: true }));
    input.blur(); await Promise.resolve();
    expect(input.value).toBe('A custom TZID');
  });

  it('does not intercept Escape after a picker choice has closed the popup', () => {
    const input = setup('UTC');
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    const chosen = input.value;
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(escape);
    expect(input.value).toBe(chosen);
    expect(escape.defaultPrevented).toBe(false);
  });
});
