import { Ellipsis, MapPin, SlidersHorizontal, createElement as createLucideElement, type IconNode } from 'lucide';

export type NoteMediaSize = 'small' | 'medium' | 'large';
export type NoteMediaAlign = 'left' | 'right' | 'block';
export type NoteMediaLabels = { layout: string; size: string; placement: string; small: string; medium: string; large: string; smallShort: string; mediumShort: string; largeShort: string; left: string; right: string; block: string; };
export const NOTE_MEDIA_PLACEMENT_ICONS: Record<NoteMediaAlign, IconNode> = {
  left: [['rect', { x: '3', y: '4', width: '6', height: '8', rx: '1' }], ['path', { d: 'M12 5h9M12 9h7M3 16h18' }]],
  right: [['rect', { x: '15', y: '4', width: '6', height: '8', rx: '1' }], ['path', { d: 'M3 5h9M5 9h7M3 16h18' }]],
  block: [['rect', { x: '9', y: '3', width: '6', height: '5', rx: '1' }], ['path', { d: 'M3 12h18M3 16h18M3 20h18' }]],
};

/**
 * Small, DOM-only primitive for contextual controls attached to a rendered
 * note occurrence.  Widgets supply their own actions and source positions;
 * this owns only the accessible disclosure shell so it is safe to reuse from
 * CodeMirror's detached widget DOM.
 */
export function createNoteContentControls(label: string, summary: string, className = ''): {
  root: HTMLDetailsElement;
  options: HTMLDivElement;
  actions: HTMLDivElement;
} {
  const root = document.createElement('details');
  root.className = `cm-note-content-controls ${className}`.trim();
  root.setAttribute('aria-label', label);
  root.addEventListener('mousedown', event => event.stopPropagation());
  const trigger = document.createElement('summary');
  trigger.title = summary;
  const compactCardMenu = className.includes('cm-link-card-widget__controls');
  if (compactCardMenu) {
    trigger.setAttribute('aria-label', summary);
    trigger.append(
      createLucideElement(Ellipsis, { 'aria-hidden': 'true', 'stroke-width': '1.9' }),
      Object.assign(document.createElement('span'), { className: 'cm-note-content-controls__sr-label', textContent: summary }),
    );
  } else {
    const chevron = document.createElement('span');
    chevron.className = 'cm-note-content-controls__chevron jin-chevron jin-chevron--disclosure';
    chevron.dataset.direction = 'down';
    chevron.setAttribute('aria-hidden', 'true');
    trigger.append(
      createLucideElement(SlidersHorizontal, { 'aria-hidden': 'true', 'stroke-width': '1.75' }),
      Object.assign(document.createElement('span'), { textContent: summary }),
      chevron,
    );
  }
  root.append(trigger);
  const options = document.createElement('div');
  options.className = 'cm-note-content-controls__options';
  const actions = document.createElement('div');
  actions.className = 'cm-note-content-controls__actions';
  root.append(options, actions);
  root.addEventListener('toggle', () => {
    const isPopup = root.classList.contains('cm-inline-link-controls__disclosure')
      || root.classList.contains('cm-link-card-widget__controls');
    if (!isPopup) return;
    if (!root.open) {
      actions.style.removeProperty('inset-inline-start');
      actions.style.removeProperty('inset-inline-end');
      root.removeAttribute('data-popup-above');
      return;
    }
    requestAnimationFrame(() => {
      const trigger = root.querySelector('summary');
      if (!trigger) return;
      const viewportBounds = trigger.closest<HTMLElement>('.cm-scroller')?.getBoundingClientRect();
      const bounds = trigger.getBoundingClientRect();
      const edge = 4;
      const leftEdge = viewportBounds?.left ?? edge;
      const rightEdge = viewportBounds?.right ?? window.innerWidth - edge;
      actions.style.maxInlineSize = `${Math.max(0, rightEdge - leftEdge - edge * 2)}px`;
      const isCardPopup = root.classList.contains('cm-link-card-widget__controls');
      if (isCardPopup) {
        const popup = actions.getBoundingClientRect();
        // Card triggers follow the metadata edge. A short title in a narrow
        // writing column can leave less room on that side than the menu needs.
        // Shift only the open menu inside the scroller bounds.
        const left = Math.max(leftEdge + edge, Math.min(bounds.right - popup.width, rightEdge - popup.width - edge));
        actions.style.insetInlineStart = `${left - bounds.left}px`;
        actions.style.insetInlineEnd = 'auto';
        root.toggleAttribute('data-popup-above', popup.bottom > window.innerHeight - edge && bounds.top - popup.height > edge);
        return;
      }
      const popup = actions.getBoundingClientRect();
      const left = Math.max(leftEdge + edge, Math.min(bounds.left, rightEdge - popup.width - edge));
      actions.style.insetInlineStart = `${left - bounds.left}px`;
      actions.style.insetInlineEnd = 'auto';
      root.toggleAttribute('data-popup-above', popup.bottom > window.innerHeight - edge && bounds.top - popup.height > edge);
    });
  });
  root.addEventListener('keydown', event => {
    // Controls rendered inside CodeMirror must own keyboard activation and
    // focus traversal. Let the browser perform the native summary/button
    // default action while preventing editor keymaps from treating Enter,
    // Space, or Tab as document edits.
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'Tab') {
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape' && root.open) {
      event.preventDefault();
      event.stopPropagation();
      root.open = false;
      trigger.focus();
    }
  });
  return { root, options, actions };
}

export function createNoteContentGroup(label: string, segmented = false): HTMLDivElement {
  const group = document.createElement('div');
  group.className = segmented ? 'cm-note-content-controls__group jin-segmented-control' : 'cm-note-content-controls__group';
  group.setAttribute('role', 'group'); group.setAttribute('aria-label', label);
  return group;
}

export function createNoteContentButton(label: string, options: { pressed?: boolean; compactLabel?: string; action?: boolean } = {}): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button'; button.setAttribute('aria-label', label); button.title = label;
  button.className = options.action ? 'cm-note-content-controls__action' : 'jin-segmented-control__item';
  if (options.compactLabel) button.append(Object.assign(document.createElement('span'), { textContent: options.compactLabel }));
  if (options.pressed !== undefined) button.setAttribute('aria-pressed', String(options.pressed));
  button.addEventListener('keydown', event => {
    // Widget buttons live inside CodeMirror. Keep native activation and focus
    // navigation from reaching editor keymaps, which would otherwise alter the
    // authored Markdown while a map action receives Enter or Space.
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'Tab') event.stopPropagation();
  });
  return button;
}

/** Gives explicit Google Maps actions a shared, compact visual identity. */
export function setNoteMapAction(button: HTMLButtonElement, label: string, accessibleLabel = label): void {
  button.classList.add('jin-map-action');
  const content = [
    createLucideElement(MapPin, { 'aria-hidden': 'true', 'stroke-width': '1.85' }),
    Object.assign(document.createElement('span'), { textContent: label }),
  ];
  if (accessibleLabel !== label) {
    content.push(Object.assign(document.createElement('span'), {
      className: 'jin-map-action__context',
      textContent: accessibleLabel.replace(label + ': ', ''),
    }));
  }
  button.replaceChildren(...content);
  button.setAttribute('aria-label', accessibleLabel);
  button.title = accessibleLabel;
}

/** Shared layout controls; consumers retain their source-position data adapters. */
export function createNoteMediaLayoutGroups(options: { labels: NoteMediaLabels; size: NoteMediaSize; align: NoteMediaAlign; onSize: (button: HTMLButtonElement, size: NoteMediaSize) => void; onAlign: (button: HTMLButtonElement, align: NoteMediaAlign) => void; }): { sizes: HTMLDivElement; placements: HTMLDivElement } {
  const { labels } = options;
  const sizes = createNoteContentGroup(labels.size, true);
  const placements = createNoteContentGroup(labels.placement, true);
  for (const [size, label, compactLabel] of [['small', labels.small, labels.smallShort], ['medium', labels.medium, labels.mediumShort], ['large', labels.large, labels.largeShort]] as const) {
    const button = createNoteContentButton(label, { compactLabel, pressed: options.size === size }); options.onSize(button, size); sizes.append(button);
  }
  for (const [align, label] of [['left', labels.left], ['right', labels.right], ['block', labels.block]] as const) {
    const button = createNoteContentButton(label, { pressed: options.align === align });
    button.append(createLucideElement(NOTE_MEDIA_PLACEMENT_ICONS[align], { class: `cm-note-content-controls__placement-glyph cm-note-content-controls__placement-glyph--${align} cm-image-layout__wrap-glyph cm-image-layout__wrap-glyph--${align}`, 'aria-hidden': 'true', 'stroke-width': '1.75' }));
    options.onAlign(button, align); placements.append(button);
  }
  return { sizes, placements };
}

export function noteContentLabels(): { open: string; openShort: string; edit: string; editCard: string; editLinkMarkdown: string; controls: string; renameTitle: string; title: string; save: string; cancel: string; showAsCard: string; showInline: string; loadPreview: string; loadMap: string; reloadMap: string; retryPreview: string; previewUnavailable: string } {
  const portuguese = document.documentElement.lang.toLowerCase().startsWith('pt') || navigator.language.toLowerCase().startsWith('pt');
  return portuguese
    ? { open: 'Abrir link no navegador', openShort: 'Abrir no navegador', edit: 'Editar Markdown', editCard: 'Editar cartão de link', editLinkMarkdown: 'Editar Markdown do link', controls: 'Opções', renameTitle: 'Renomear título', title: 'Título', save: 'Salvar', cancel: 'Cancelar', showAsCard: 'Mostrar como cartão', showInline: 'Mostrar em linha', loadPreview: 'Carregar prévia', loadMap: 'Carregar mapa', reloadMap: 'Recarregar mapa', retryPreview: 'Tentar prévia novamente', previewUnavailable: 'Prévia indisponível' }
    : { open: 'Open link in browser', openShort: 'Open in browser', edit: 'Edit Markdown', editCard: 'Edit link card', editLinkMarkdown: 'Edit link Markdown', controls: 'Options', renameTitle: 'Rename title', title: 'Title', save: 'Save', cancel: 'Cancel', showAsCard: 'Show as card', showInline: 'Show inline', loadPreview: 'Load preview', loadMap: 'Load map', reloadMap: 'Reload map', retryPreview: 'Retry preview', previewUnavailable: 'Preview unavailable' };
}

/** A small editor that keeps an occurrence-local rename in the surrounding widget. */
export function showNoteTitleEditor(action: HTMLButtonElement, labels: Pick<ReturnType<typeof noteContentLabels>, 'title' | 'save' | 'cancel'>, initialTitle: string, onSave: (title: string) => void): void {
  const parent = action.parentElement;
  if (!parent || parent.querySelector('.cm-note-title-editor')) return;
  const form = document.createElement('form');
  form.className = 'cm-note-title-editor';
  const input = document.createElement('input');
  input.type = 'text'; input.name = 'title'; input.value = initialTitle; input.maxLength = 160; input.setAttribute('aria-label', labels.title);
  const save = document.createElement('button'); save.type = 'submit'; save.textContent = labels.save;
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = labels.cancel;
  const updatePopupPosition = (): void => {
    requestAnimationFrame(() => parent.closest('details')?.dispatchEvent(new Event('toggle')));
  };
  const close = (): void => {
    form.remove();
    action.hidden = false;
    updatePopupPosition();
    action.focus();
  };
  form.addEventListener('submit', event => { event.preventDefault(); const title = input.value.trim(); if (title) onSave(title); close(); });
  cancel.addEventListener('click', close);
  form.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); close(); } event.stopPropagation(); });
  form.addEventListener('pointerdown', event => event.stopPropagation());
  action.hidden = true;
  form.append(input, save, cancel);
  parent.append(form);
  updatePopupPosition();
  input.focus({ preventScroll: true });
  input.select();
}

export function noteMediaLabels(kind: 'image' | 'embed'): NoteMediaLabels & { actions: string; below: string; belowShort: string; source: string; sourceShort: string; load: string; loadMap: string; reloadMap: string; openOriginal: string; openMap: string } {
  const portuguese = document.documentElement.lang.toLowerCase().startsWith('pt') || navigator.language.toLowerCase().startsWith('pt');
  const embed = kind === 'embed'; const noun = portuguese ? (embed ? 'incorporação' : 'imagem') : (embed ? 'embed' : 'image');
  return portuguese
    ? { layout: `Layout da ${noun}`, size: `Tamanho da ${noun}`, placement: `Posição da ${noun}`, actions: `Ações da ${noun}`, small: 'Pequena', medium: 'Média', large: 'Grande', smallShort: 'P', mediumShort: 'M', largeShort: 'G', left: `${noun[0].toUpperCase()}${noun.slice(1)} à esquerda`, right: `${noun[0].toUpperCase()}${noun.slice(1)} à direita`, block: 'Em linha própria', below: 'Continuar abaixo', belowShort: 'Continuar abaixo', source: `Editar código-fonte da ${noun}`, sourceShort: 'Editar Markdown', load: 'Carregar mídia', loadMap: 'Carregar mapa', reloadMap: 'Recarregar mapa', openOriginal: 'Abrir original', openMap: 'Abrir no Google Maps' }
    : { layout: `${embed ? 'Embed' : 'Image'} layout`, size: `${embed ? 'Embed' : 'Image'} size`, placement: `${embed ? 'Embed' : 'Image'} placement`, actions: `${embed ? 'Embed' : 'Image'} actions`, small: 'Small', medium: 'Medium', large: 'Large', smallShort: 'S', mediumShort: 'M', largeShort: 'L', left: `${embed ? 'Embed' : 'Image'} left`, right: `${embed ? 'Embed' : 'Image'} right`, block: 'Own line', below: 'Continue below', belowShort: 'Continue below', source: `Edit ${noun} source`, sourceShort: 'Edit Markdown', load: 'Load media', loadMap: 'Load map', reloadMap: 'Reload map', openOriginal: 'Open original', openMap: 'Open in Google Maps' };
}
