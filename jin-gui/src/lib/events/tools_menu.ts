import { eventMessage, type EventLocaleKey } from './locale';

export interface EventToolsMenuActions {
  newPrep?: () => void;
  findPrep?: () => void;
  findRelated?: () => void;
}

export interface EventToolsMenuOptions {
  locale: EventLocaleKey;
  actions: EventToolsMenuActions;
}

type ToolAction = {
  id: keyof EventToolsMenuActions;
  icon: 'square-pen' | 'search' | 'link';
  label: string;
  run: () => void;
};

/** A native disclosure for private Jin resources attached to an event. */
export function createEventToolsMenu(options: EventToolsMenuOptions): HTMLElement | null {
  const { locale, actions } = options;
  const items: ToolAction[] = [];
  if (actions.newPrep) items.push({ id: 'newPrep', icon: 'square-pen', label: eventMessage('newPrepNote', locale), run: actions.newPrep });
  if (actions.findPrep) items.push({ id: 'findPrep', icon: 'search', label: eventMessage('findPrep', locale), run: actions.findPrep });
  if (actions.findRelated) items.push({ id: 'findRelated', icon: 'link', label: eventMessage('findRelated', locale), run: actions.findRelated });
  if (items.length === 0) return null;

  const root = document.createElement('div');
  root.className = 'event-tools-menu';
  root.setAttribute('aria-label', eventMessage('jinTools', locale));
  const details = document.createElement('details');
  details.className = 'event-tools-menu__disclosure';
  const summary = document.createElement('summary');
  summary.className = 'event-tools-menu__trigger tap-target';
  summary.setAttribute('aria-haspopup', 'menu');
  summary.setAttribute('aria-expanded', 'false');
  summary.setAttribute('aria-label', eventMessage('jinTools', locale));
  const triggerIcon = document.createElement('i');
  triggerIcon.setAttribute('data-lucide', 'sliders-horizontal');
  triggerIcon.setAttribute('aria-hidden', 'true');
  const triggerLabel = document.createElement('span');
  triggerLabel.textContent = eventMessage('jinTools', locale);
  summary.append(triggerIcon, triggerLabel);
  details.appendChild(summary);

  const menu = document.createElement('div');
  menu.className = 'event-tools-menu__items';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', eventMessage('manageJinResources', locale));
  const buttons: HTMLButtonElement[] = [];
  for (const item of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'event-tools-menu__item tap-target';
    button.dataset.tool = item.id;
    button.setAttribute('role', 'menuitem');
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', item.icon);
    icon.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = item.label;
    button.append(icon, label);
    button.addEventListener('click', () => {
      close(false);
      item.run();
    });
    buttons.push(button);
    menu.appendChild(button);
  }
  details.appendChild(menu);
  root.appendChild(details);

  let dismissalController: AbortController | null = null;
  // Clicking an item moves focus away from <summary> before the browser emits
  // the item click. Keep that pointer transaction alive so focusout cannot
  // close the native disclosure and swallow the requested action.
  let pointerInside = false;
  const close = (restoreFocus: boolean): void => {
    if (!details.open) return;
    details.open = false;
    summary.setAttribute('aria-expanded', 'false');
    dismissalController?.abort();
    dismissalController = null;
    if (restoreFocus) summary.focus();
  };
  const activateDismissal = (): void => {
    dismissalController?.abort();
    dismissalController = new AbortController();
    document.addEventListener('pointerdown', event => {
      if (!root.contains(event.target as Node)) close(false);
    }, { capture: true, signal: dismissalController.signal });
  };
  details.addEventListener('toggle', () => {
    summary.setAttribute('aria-expanded', String(details.open));
    if (details.open) activateDismissal();
    else {
      dismissalController?.abort();
      dismissalController = null;
    }
  });
  details.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    }
  });
  const focusMenuItem = (index: number): void => {
    window.setTimeout(() => {
      if (details.open) buttons[index]?.focus();
    });
  };
  summary.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      details.open = true;
      focusMenuItem(0);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      details.open = true;
      focusMenuItem(buttons.length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      focusMenuItem(0);
    }
  });
  details.addEventListener('focusout', () => {
    queueMicrotask(() => {
      if (details.open && !pointerInside && !details.contains(document.activeElement)) close(false);
    });
  });
  root.addEventListener('pointerdown', () => {
    pointerInside = true;
  }, { capture: true });
  root.addEventListener('pointerup', () => {
    // Let the native click finish before a later focus transition can dismiss
    // the disclosure.
    queueMicrotask(() => { pointerInside = false; });
  }, { capture: true });
  root.addEventListener('pointercancel', () => {
    pointerInside = false;
  }, { capture: true });
  menu.addEventListener('keydown', event => {
    const current = document.activeElement as HTMLButtonElement | null;
    const index = current ? buttons.indexOf(current) : -1;
    if (index < 0) return;
    const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length
      : event.key === 'ArrowUp' ? (index - 1 + buttons.length) % buttons.length
      : event.key === 'Home' ? 0
      : event.key === 'End' ? buttons.length - 1
      : -1;
    if (next >= 0) {
      event.preventDefault();
      buttons[next].focus();
    }
  });
  return root;
}
