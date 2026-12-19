// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bindNotificationActionMenus, renderNotificationActionSet } from '../lib/notifications/actions';
import { invitationFixture, taskReminderFixture } from './notifications_fixtures';

describe('notification action surface', () => {
  let root: HTMLElement;

  beforeEach(() => {
    document.body.innerHTML = '';
    localStorage.removeItem('jin:event-locale');
    root = document.createElement('div');
    document.body.append(root);
  });

  afterEach(() => document.body.replaceChildren());

  it('uses distinct semantic RSVP controls without making Accept a default primary action', () => {
    root.append(renderNotificationActionSet(invitationFixture()));
    const accept = root.querySelector<HTMLButtonElement>('[data-notification-action="respond-allow"]')!;
    const maybe = root.querySelector<HTMLButtonElement>('[data-notification-action="respond-maybe"]')!;
    const decline = root.querySelector<HTMLButtonElement>('[data-notification-action="respond-refuse"]')!;

    expect(accept.classList.contains('notification-action--rsvp-allow')).toBe(true);
    expect(accept.classList.contains('btn-primary')).toBe(false);
    expect(maybe.classList.contains('notification-action--rsvp-maybe')).toBe(true);
    expect(decline.classList.contains('notification-action--rsvp-refuse')).toBe(true);
    expect(root.querySelector('[aria-label="Invitation response"]')).not.toBeNull();
    expect(root.textContent).toContain('Your response is still needed.');
  });

  it('keeps provider truth visible and marks only the confirmed RSVP choice', () => {
    root.append(renderNotificationActionSet(invitationFixture({ provider_response_status: 'tentative' })));
    expect(root.querySelector('[data-notification-action="respond-maybe"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('[data-notification-action="respond-allow"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(root.textContent).toContain('Current response: Maybe.');
  });

  it('presents read, snooze, and dismiss through existing action identifiers', () => {
    root.append(renderNotificationActionSet(taskReminderFixture()));
    expect(root.querySelector('[data-notification-actions]')).not.toBeNull();
    expect(root.querySelector('[data-notification-action="toggle-read"]')?.textContent).toContain('Mark read');
    expect(root.querySelector('[data-notification-action="defer"]')?.textContent).toContain('Defer 1 hour');
    expect(root.querySelector('[data-notification-action="defer-tomorrow"]')?.textContent).toContain('Defer until tomorrow morning');
    expect(root.querySelector('[data-notification-action="defer-custom"]')?.textContent).toContain('Defer until…');
    expect(root.querySelector('[data-notification-action="dismiss"]')?.textContent).toContain('Dismiss');
  });

  it('supports keyboard menu navigation and Escape focus return', () => {
    root.append(renderNotificationActionSet(taskReminderFixture()));
    bindNotificationActionMenus(root);
    const disclosure = root.querySelector<HTMLDetailsElement>('.notification-snooze-menu')!;
    const trigger = disclosure.querySelector<HTMLElement>('summary')!;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(disclosure.open).toBe(true);
    expect(document.activeElement?.getAttribute('data-notification-action')).toBe('defer');
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(disclosure.open).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps a disabled snooze disclosure inert for pointer and keyboard input', () => {
    root.append(renderNotificationActionSet(taskReminderFixture({
      capabilities: { ...taskReminderFixture().capabilities, can_defer: false },
    })));
    bindNotificationActionMenus(root);
    const disclosure = root.querySelector<HTMLDetailsElement>('.notification-snooze-menu')!;
    const trigger = disclosure.querySelector<HTMLElement>('summary')!;
    expect(trigger.getAttribute('aria-disabled')).toBe('true');
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(disclosure.open).toBe(false);
    trigger.click();
    expect(disclosure.open).toBe(false);
  });

  it('localizes its own action labels for Portuguese', () => {
    localStorage.setItem('jin:event-locale', 'pt-BR');
    root.append(renderNotificationActionSet(invitationFixture()));
    expect(root.textContent).toContain('Aceitar');
    expect(root.textContent).toContain('Adiar');
    expect(root.textContent).toContain('Dispensar');
    expect(root.textContent).toContain('Sua resposta ainda é necessária.');
  });
});
