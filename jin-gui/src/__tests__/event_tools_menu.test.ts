// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initIcons } from '../lib/icons';
import { createEventToolsMenu } from '../lib/events/tools_menu';

beforeEach(() => document.body.replaceChildren());

describe('event tools menu', () => {
  it('keeps only supported resource actions in an accessible localized menu', () => {
    const newPrep = vi.fn();
    const findRelated = vi.fn();
    const menu = createEventToolsMenu({ locale: 'pt-BR', actions: { newPrep, findRelated } });
    expect(menu?.getAttribute('aria-label')).toBe('Ferramentas do Jin');
    document.body.appendChild(menu!);
    initIcons(menu!);
    const summary = menu!.querySelector<HTMLElement>('summary')!;
    summary.click();
    expect(menu!.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('Gerenciar recursos privados do Jin');
    expect(menu!.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
    expect(menu!.querySelector('svg.lucide-square-pen')).not.toBeNull();
    expect(menu!.querySelector('svg.lucide-sliders-horizontal')).not.toBeNull();
    (menu!.querySelector('[data-tool="newPrep"]') as HTMLButtonElement).click();
    expect(newPrep).toHaveBeenCalledOnce();
    expect(findRelated).not.toHaveBeenCalled();
  });

  it('closes on Escape and restores the trigger focus', () => {
    const menu = createEventToolsMenu({ locale: 'en', actions: { findPrep: vi.fn(), findRelated: vi.fn() } })!;
    document.body.appendChild(menu);
    const details = menu.querySelector('details')!;
    const summary = menu.querySelector<HTMLElement>('summary')!;
    summary.click();
    (menu.querySelector('[role="menuitem"]') as HTMLButtonElement).focus();
    (menu.querySelector('[role="menuitem"]') as HTMLButtonElement)
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });

  it('runs an item after pointer focus leaves the disclosure trigger', async () => {
    const findPrep = vi.fn();
    const menu = createEventToolsMenu({ locale: 'en', actions: { findPrep } })!;
    document.body.appendChild(menu);
    const summary = menu.querySelector<HTMLElement>('summary')!;
    const button = menu.querySelector<HTMLButtonElement>('[data-tool="findPrep"]')!;
    summary.click();
    summary.focus();
    button.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    summary.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: button }));
    await new Promise(resolve => queueMicrotask(resolve));
    button.click();
    expect(findPrep).toHaveBeenCalledOnce();
  });

  it('closes when a pointer leaves the open menu', async () => {
    const menu = createEventToolsMenu({ locale: 'en', actions: { findPrep: vi.fn() } })!;
    document.body.appendChild(menu);
    const details = menu.querySelector('details')!;
    details.open = true;
    await new Promise(resolve => setTimeout(resolve, 0));
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(details.open).toBe(false);
  });

  it('moves keyboard focus into the menu and supports roving arrows', async () => {
    const menu = createEventToolsMenu({ locale: 'en', actions: { newPrep: vi.fn(), findPrep: vi.fn(), findRelated: vi.fn() } })!;
    document.body.appendChild(menu);
    const summary = menu.querySelector<HTMLElement>('summary')!;
    summary.focus();
    summary.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    const buttons = menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    expect(document.activeElement).toBe(buttons[0]);
    buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement).toBe(buttons[2]);
    buttons[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(document.activeElement).toBe(buttons[0]);
  });

  it('omits the menu when no truthful resource action is available', () => {
    expect(createEventToolsMenu({ locale: 'en', actions: {} })).toBeNull();
  });
});
