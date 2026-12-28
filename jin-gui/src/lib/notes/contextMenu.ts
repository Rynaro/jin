import type { NoteDto } from '../../types/dto';
import { noteDisplayTitle } from './transform';

export interface NoteContextMenuTag {
  slug: string;
  name: string;
  color?: string;
}

export interface NoteContextMenuFolder {
  path: string;
  name: string;
}

export interface NoteContextMenuOptions {
  tags?: NoteContextMenuTag[];
  folders?: NoteContextMenuFolder[];
}

export type NoteContextAction =
  | 'new-in-folder'
  | 'reveal-folder'
  | 'duplicate'
  | 'rename'
  | 'attach'
  | 'tag-toggle'
  | 'move'
  | 'archive'
  | 'restore-archive'
  | 'delete'
  | 'restore-delete';

interface OpenMenuOptions {
  event: MouseEvent | KeyboardEvent;
  note: NoteDto;
  target: HTMLElement;
  options?: NoteContextMenuOptions;
}

let activeMenu: HTMLElement | null = null;
let activeTarget: HTMLElement | null = null;
let cleanupActiveMenu: (() => void) | null = null;
let activeFlyout: HTMLElement | null = null;
let activeFlyoutOwner: HTMLElement | null = null;
let closeActiveFlyout: (() => void) | null = null;
let cancelPendingFlyoutOpen: (() => void) | null = null;
let flyoutSequence = 0;

function closeActiveMenu(returnFocus = false): void {
  const target = activeTarget;
  cancelPendingFlyoutOpen?.();
  cancelPendingFlyoutOpen = null;
  closeActiveFlyout?.();
  closeActiveFlyout = null;
  activeFlyout = null;
  activeFlyoutOwner = null;
  cleanupActiveMenu?.();
  cleanupActiveMenu = null;
  activeMenu?.remove();
  activeMenu = null;
  activeTarget?.removeAttribute('data-context-target');
  activeTarget = null;
  if (returnFocus && target?.isConnected) target.focus({ preventScroll: true });
}

function dispatchAction(noteId: string, action: NoteContextAction, value?: string): void {
  window.dispatchEvent(new CustomEvent('notes-context-action', { detail: { action, noteId, value } }));
}

function menuItem(label: string, action?: NoteContextAction, value?: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'note-context-menu__item';
  button.setAttribute('role', 'menuitem');
  button.textContent = label;
  if (action) button.dataset.noteContextAction = action;
  if (value !== undefined) button.dataset.noteContextValue = value;
  return button;
}

function currentDestinationItem(label: string): HTMLButtonElement {
  const button = menuItem(label);
  button.disabled = true;
  button.classList.add('note-context-menu__item--current');
  button.setAttribute('aria-label', `${label}, current folder`);
  const check = document.createElement('span');
  check.className = 'note-context-menu__check';
  check.textContent = '✓';
  check.setAttribute('aria-hidden', 'true');
  button.append(check);
  return button;
}

function separator(): HTMLDivElement {
  const divider = document.createElement('div');
  divider.className = 'note-context-menu__separator';
  divider.setAttribute('role', 'separator');
  return divider;
}

function positionFlyout(flyout: HTMLElement, trigger: HTMLElement): void {
  const margin = 8;
  const triggerRect = trigger.getBoundingClientRect();
  const flyoutRect = flyout.getBoundingClientRect();
  const spaceRight = window.innerWidth - triggerRect.right - margin;
  const spaceLeft = triggerRect.left - margin;
  const opensRight = spaceRight >= flyoutRect.width || spaceRight >= spaceLeft;
  const unclampedLeft = opensRight ? triggerRect.right - 4 : triggerRect.left - flyoutRect.width + 4;
  const left = Math.max(margin, Math.min(unclampedLeft, window.innerWidth - flyoutRect.width - margin));
  const top = Math.max(margin, Math.min(triggerRect.top - 5, window.innerHeight - flyoutRect.height - margin));
  flyout.style.left = `${left}px`;
  flyout.style.top = `${top}px`;
}

function submenuItem(label: string, submenu: HTMLElement): HTMLDivElement {
  const group = document.createElement('div');
  group.className = 'note-context-menu__submenu';
  submenu.id = `note-context-flyout-${++flyoutSequence}`;
  const trigger = menuItem(label);
  trigger.classList.add('note-context-menu__submenu-trigger');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  const chevron = document.createElement('span');
  chevron.className = 'note-context-menu__chevron jin-chevron jin-chevron--navigation';
  chevron.dataset.direction = 'right';
  chevron.setAttribute('aria-hidden', 'true');
  trigger.append(chevron);
  const focusFirstChoice = (): void => {
    submenu.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)')?.focus({ preventScroll: true });
  };
  let closeTimer: number | null = null;
  const cancelClose = (): void => {
    if (closeTimer === null) return;
    window.clearTimeout(closeTimer);
    closeTimer = null;
  };
  const close = (): void => {
    cancelClose();
    cancelPendingFlyoutOpen?.();
    cancelPendingFlyoutOpen = null;
    if (activeFlyout === submenu) {
      activeFlyout = null;
      activeFlyoutOwner = null;
      closeActiveFlyout = null;
    }
    submenu.classList.remove('note-context-menu__flyout--portal');
    submenu.remove();
    group.classList.remove('is-open');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-controls');
  };
  const scheduleClose = (): void => {
    cancelClose();
    closeTimer = window.setTimeout(close, 250);
  };
  const open = (): void => {
    cancelClose();
    cancelPendingFlyoutOpen?.();
    cancelPendingFlyoutOpen = null;
    if (activeFlyout !== submenu) closeActiveFlyout?.();
    activeFlyout = submenu;
    activeFlyoutOwner = group;
    closeActiveFlyout = close;
    group.classList.add('is-open');
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', submenu.id);
    submenu.classList.add('note-context-menu__flyout--portal');
    document.body.append(submenu);
    positionFlyout(submenu, trigger);
  };
  const requestOpen = (immediate: boolean): void => {
    if (immediate || !activeFlyout || activeFlyout === submenu) {
      open();
      return;
    }
    cancelPendingFlyoutOpen?.();
    const timer = window.setTimeout(() => {
      cancelPendingFlyoutOpen = null;
      open();
    }, 220);
    cancelPendingFlyoutOpen = () => window.clearTimeout(timer);
  };
  trigger.addEventListener('click', () => {
    requestOpen(true);
    focusFirstChoice();
  });
  trigger.addEventListener('keydown', event => {
    if (event.key !== 'ArrowRight') return;
    event.preventDefault();
    requestOpen(true);
    focusFirstChoice();
  });
  group.addEventListener('pointerenter', () => {
    cancelClose();
    requestOpen(false);
  });
  group.addEventListener('pointerleave', () => {
    cancelPendingFlyoutOpen?.();
    cancelPendingFlyoutOpen = null;
    if (activeFlyout === submenu) scheduleClose();
  });
  submenu.addEventListener('pointerenter', cancelClose);
  submenu.addEventListener('pointerleave', scheduleClose);
  group.append(trigger);
  return group;
}

function buildTagMenu(note: NoteDto, tags: NoteContextMenuTag[] | undefined): HTMLElement {
  const submenu = document.createElement('div');
  submenu.className = 'note-context-menu__flyout';
  submenu.setAttribute('role', 'menu');
  submenu.setAttribute('aria-label', 'Tags');
  const known = new Map(tags?.map(tag => [tag.slug, tag]) ?? []);
  for (const slug of note.tags) {
    if (!known.has(slug)) known.set(slug, { slug, name: slug });
  }
  if (known.size === 0) {
    const empty = menuItem('No tags available');
    empty.disabled = true;
    submenu.append(empty);
    return submenu;
  }
  for (const tag of known.values()) {
    const button = menuItem(tag.name, 'tag-toggle', tag.slug);
    button.setAttribute('role', 'menuitemcheckbox');
    button.setAttribute('aria-checked', String(note.tags.includes(tag.slug)));
    const marker = document.createElement('span');
    marker.className = 'note-context-menu__tag-marker';
    marker.setAttribute('aria-hidden', 'true');
    const check = document.createElement('span');
    check.className = 'note-context-menu__tag-check';
    check.textContent = note.tags.includes(tag.slug) ? '✓' : '';
    const swatch = document.createElement('span');
    swatch.className = 'note-context-menu__tag-swatch';
    if (tag.color) {
      swatch.dataset.color = tag.color;
      if (/^#[\da-f]{6}$/i.test(tag.color)) swatch.style.setProperty('--tag-context-color', tag.color);
    }
    marker.append(check, swatch);
    button.prepend(marker);
    submenu.append(button);
  }
  return submenu;
}

function buildMoveMenu(note: NoteDto, folders: NoteContextMenuFolder[] | undefined): HTMLElement {
  const submenu = document.createElement('div');
  submenu.className = 'note-context-menu__flyout';
  submenu.setAttribute('role', 'menu');
  submenu.setAttribute('aria-label', 'Move note');
  submenu.append(note.folder_path ? menuItem('Notes', 'move', '') : currentDestinationItem('Notes'));
  for (const folder of folders ?? []) {
    submenu.append(folder.path === (note.folder_path ?? '')
      ? currentDestinationItem(folder.name)
      : menuItem(folder.name, 'move', folder.path));
  }
  return submenu;
}

function positionMenu(menu: HTMLElement, point: { x: number; y: number }): void {
  menu.style.left = '0px';
  menu.style.top = '0px';
  document.body.append(menu);
  const margin = 8;
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(margin, Math.min(point.x, window.innerWidth - rect.width - margin))}px`;
  menu.style.top = `${Math.max(margin, Math.min(point.y, window.innerHeight - rect.height - margin))}px`;
}

function focusNextItem(menu: HTMLElement, current: HTMLElement, direction: 1 | -1): void {
  const items = Array.from(menu.querySelectorAll<HTMLButtonElement>(':scope > .note-context-menu__item:not(:disabled), :scope > .note-context-menu__submenu > .note-context-menu__submenu-trigger'));
  const index = items.indexOf(current as HTMLButtonElement);
  items[(index + direction + items.length) % items.length]?.focus();
}

/** Opens a list-row menu while preserving the active note editor. */
export function openNoteContextMenu({ event, note, target, options }: OpenMenuOptions): void {
  event.preventDefault();
  closeActiveMenu(false);
  const menu = document.createElement('div');
  menu.className = 'note-context-menu';
  menu.dataset.noteContextMenu = '';
  menu.dataset.noteId = note.id;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', `Note actions for ${noteDisplayTitle(note.title)}`);

  if (note.status === 'deleted') {
    menu.append(menuItem('Restore note', 'restore-delete'));
  } else {
    menu.append(menuItem(note.folder_path ? 'New note in this folder' : 'New note in Notes', 'new-in-folder', note.folder_path ?? ''));
    if (note.folder_path) {
      menu.append(menuItem('Reveal folder', 'reveal-folder', note.folder_path));
    }
    menu.append(separator());
    menu.append(menuItem('Rename', 'rename'), menuItem('Duplicate', 'duplicate'), menuItem('Attach to event', 'attach'), separator());
    menu.append(submenuItem('Tags', buildTagMenu(note, options?.tags)));
    menu.append(submenuItem('Move to', buildMoveMenu(note, options?.folders)), separator());
    menu.append(menuItem(note.status === 'archived' ? 'Restore from Archive' : 'Archive', note.status === 'archived' ? 'restore-archive' : 'archive'), separator());
    const deleteItem = menuItem('Delete', 'delete');
    deleteItem.classList.add('note-context-menu__item--danger');
    menu.append(deleteItem);
  }

  const point = event instanceof KeyboardEvent
    ? (() => { const rect = target.getBoundingClientRect(); return { x: rect.left + 20, y: rect.top + 24 }; })()
    : { x: event.clientX, y: event.clientY };
  positionMenu(menu, point);
  target.dataset.contextTarget = 'true';
  activeMenu = menu;
  activeTarget = target;

  const isMenuSurface = (node: Node): boolean => menu.contains(node) || activeFlyout?.contains(node) === true;

  const dismissOutside = (pointerEvent: PointerEvent): void => {
    if (activeMenu !== menu) return;
    if (!(pointerEvent.target instanceof Node) || !isMenuSurface(pointerEvent.target)) closeActiveMenu(false);
  };
  const dismissOnViewportChange = (scrollEvent?: Event): void => {
    if (activeMenu !== menu) return;
    if (scrollEvent?.target instanceof Node && menu.contains(scrollEvent.target)) return;
    closeActiveMenu(false);
  };
  const dismissOnFocusOutside = (focusEvent: FocusEvent): void => {
    if (activeMenu !== menu) return;
    if (!(focusEvent.target instanceof Node) || !isMenuSurface(focusEvent.target)) closeActiveMenu(false);
  };
  const dismissOnWindowBlur = (): void => {
    if (activeMenu === menu) closeActiveMenu(false);
  };
  const onKeydown = (keyEvent: KeyboardEvent): void => {
    const current = keyEvent.target instanceof HTMLElement ? keyEvent.target : null;
    if (keyEvent.key === 'Escape') {
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      const flyout = current?.closest<HTMLElement>('.note-context-menu__flyout');
      const group = flyout === activeFlyout ? activeFlyoutOwner : null;
      if (group && activeFlyout === flyout) {
        closeActiveFlyout?.();
        group.querySelector<HTMLButtonElement>('.note-context-menu__submenu-trigger')?.focus({ preventScroll: true });
      } else closeActiveMenu(true);
    } else if (keyEvent.key === 'Tab') {
      closeActiveMenu(false);
    } else if (current && isMenuSurface(current) && (keyEvent.key === 'ArrowDown' || keyEvent.key === 'ArrowUp')) {
      keyEvent.preventDefault();
      focusNextItem(current.closest<HTMLElement>('[role="menu"]') ?? menu, current, keyEvent.key === 'ArrowDown' ? 1 : -1);
    } else if (keyEvent.key === 'ArrowLeft' && current?.closest('.note-context-menu__flyout')) {
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      const flyout = current.closest<HTMLElement>('.note-context-menu__flyout');
      const group = flyout === activeFlyout ? activeFlyoutOwner : null;
      closeActiveFlyout?.();
      group?.querySelector<HTMLButtonElement>('.note-context-menu__submenu-trigger')?.focus({ preventScroll: true });
    }
  };
  const onClick = (clickEvent: MouseEvent): void => {
    const item = (clickEvent.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-note-context-action]');
    if (!item || item.disabled || !isMenuSurface(item)) return;
    const action = item.dataset.noteContextAction as NoteContextAction | undefined;
    if (!action) return;
    dispatchAction(note.id, action, item.dataset.noteContextValue);
    closeActiveMenu(false);
  };
  const repositionFlyout = (): void => {
    if (!activeFlyout) return;
    const trigger = activeFlyoutOwner?.querySelector<HTMLElement>('.note-context-menu__submenu-trigger');
    if (trigger) positionFlyout(activeFlyout, trigger);
  };
  document.addEventListener('click', onClick);
  document.addEventListener('pointerdown', dismissOutside, true);
  document.addEventListener('keydown', onKeydown, true);
  document.addEventListener('focusin', dismissOnFocusOutside, true);
  window.addEventListener('blur', dismissOnWindowBlur);
  window.addEventListener('resize', dismissOnViewportChange);
  menu.addEventListener('scroll', repositionFlyout, { passive: true });
  // The menu uses fixed positioning, so scrolling a list does not make its
  // coordinates stale. Keeping it open also avoids a right-click immediately
  // disappearing when the browser autoscrolls a focused list row.
  cleanupActiveMenu = () => {
    document.removeEventListener('click', onClick);
    document.removeEventListener('pointerdown', dismissOutside, true);
    document.removeEventListener('keydown', onKeydown, true);
    document.removeEventListener('focusin', dismissOnFocusOutside, true);
    window.removeEventListener('blur', dismissOnWindowBlur);
    window.removeEventListener('resize', dismissOnViewportChange);
    menu.removeEventListener('scroll', repositionFlyout);
  };
  menu.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)')?.focus({ preventScroll: true });
}

export function closeNoteContextMenu(): void {
  closeActiveMenu(false);
}
