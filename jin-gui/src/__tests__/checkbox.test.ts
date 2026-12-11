// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createJinCheckbox } from '../lib/ui/checkbox';

describe('createJinCheckbox', () => {
  it('keeps one native checkbox and its shared visual mark in the required order', () => {
    const control = createJinCheckbox('Show calendar invitations', 'settings-calendar-row__toggle');

    expect(control.element.classList.contains('jin-checkbox')).toBe(true);
    expect(control.element.classList.contains('settings-calendar-row__toggle')).toBe(true);
    expect(control.element.children[0]).toBe(control.input);
    expect(control.element.children[1]).toBe(control.mark);
    expect(control.input.type).toBe('checkbox');
    expect(control.mark.getAttribute('aria-hidden')).toBe('true');
    expect(control.text.textContent).toBe('Show calendar invitations');
  });

  it('preserves native checked, disabled, and indeterminate state', () => {
    const control = createJinCheckbox('Calendar');
    control.input.checked = true;
    control.input.disabled = true;
    control.input.indeterminate = true;

    expect(control.input.checked).toBe(true);
    expect(control.input.disabled).toBe(true);
    expect(control.input.indeterminate).toBe(true);
  });
});
