/**
 * notes/render.ts — DOM rendering functions for the Notes browse + detail view.
 *
 * All rendering uses <template> cloning (list rows) or createElement (detail panels).
 * No raw innerHTML string injection — only template cloning + textContent/attribute assignment.
 *
 * The controller (NotesController) calls these as a thin adapter.
 * Tested by: src/__tests__/notes_controller.test.ts
 */

import type { NoteDto, BacklinkDto, FolderDto, LinkDto, OutgoingLinkDto } from '../../types/dto';
import { noteStatusLabel, noteStatusGlyph, noteStatusTooltip, formatNoteDate, noteDisplayTitle } from './transform';
import { guardNativeDrag } from '../ui/movement';
import { initIcons } from '../icons';

let statusInfoSequence = 0;
const LINK_LABELS: Record<string, string> = { note: 'Note', task: 'Task', event: 'Calendar event' };
const LINK_ROUTES: Record<string, 'notes' | 'tasks' | 'events'> = { note: 'notes', task: 'tasks', event: 'events' };
import { mountEditor, type EditorHandle } from './editor';
import { flattenVisible, type TreeNode } from './folderTree';
import { openNoteContextMenu, type NoteContextMenuOptions } from './contextMenu';
import { NOTES_DOCUMENT_TITLE_CLASS } from '../../design-system/notes-content';

// ── Interface types ───────────────────────────────────────────────────────────

/** References to the named target elements managed by NotesController. */
export interface NotesViewElements {
  listPanel: HTMLElement;
  list: HTMLElement;
  emptyState: HTMLElement;
  loadingState: HTMLElement;
  detailPanel: HTMLElement;
  detailLoadingState: HTMLElement;
  detailNotFoundState: HTMLElement;
  detailContent: HTMLElement;
  /**
   * Optional: header container for icon-only attach/link action buttons (item 1).
   * When present, renderNoteDetail populates it with icon-only buttons rather than
   * appending full-width pills to the scroll region.
   */
  detailActions?: HTMLElement;
}

/** References to the <template> elements used for dynamic rows. */
export interface NotesTemplates {
  noteRow: HTMLTemplateElement;
  backlinkRow: HTMLTemplateElement;
  folderRow: HTMLTemplateElement;
}

/**
 * BrowseNavigateCallback — fired when the user activates a cross-object link.
 * kind: 'notes' | 'tasks' | 'events'
 * id: the Jin object id to navigate to
 */
export type BrowseNavigateCallback = (kind: 'notes' | 'tasks' | 'events', id: string) => void;

// ── Lifecycle helpers ─────────────────────────────────────────────────────────

export function showListLoading(el: NotesViewElements): void {
  el.loadingState.classList.remove('hidden');
  el.list.classList.add('hidden');
  el.emptyState.classList.add('hidden');
}

export function hideListLoading(el: NotesViewElements): void {
  el.loadingState.classList.add('hidden');
  el.list.classList.remove('hidden');
}

export function showListEmptyState(el: NotesViewElements): void {
  el.list.classList.add('hidden');
  el.emptyState.classList.remove('hidden');
}

// ── Folder tree rendering (Wave 2B — tree + keyboard nav) ────────────────────

/**
 * renderFolderTree — populate the folder rail with a recursive WAI-ARIA tree.
 *
 * Clears the container, sets role="tree", then recursively clones
 * #tmpl-folder-row for each TreeNode (treeitem + nested ul[role=group]).
 *
 * D-SELECTOR-STABILITY: retains .folder-row__btn[data-folder-path] as a
 * non-focusable div with a click-to-select listener, keeping VG-FE /
 * VG-FE-FOLDER-OPEN gates green with zero test edits.
 *
 * D-RERENDER: full re-render only on data refresh (loadFolders). Expand/collapse
 * + keyboard nav use the targeted-DOM helpers (setTreeItemExpanded, focusTreeItem).
 */
export function renderFolderTree(
  folderListEl: HTMLElement,
  templates: NotesTemplates,
  tree: TreeNode[],
  view: {
    activeFolder: string | undefined;
    expanded: Set<string>;
    focusedPath: string | null;
  },
  cb: {
    onSelect: (path: string) => void;
    onToggle: (path: string) => void;
    /** S4: drop a note onto this folder (D-DRAG-DATA). */
    onDropNote?: (folderPath: string, noteId: string) => void;
    /** S5: open the rename dialog for this folder path. */
    onRename?: (folderPath: string) => void;
    /** S5: open the delete confirm dialog for this folder path. */
    onDelete?: (folderPath: string) => void;
    /** S5: open the New Subfolder dialog with this folder as parent. */
    onNewSubfolder?: (folderPath: string) => void;
    /** Move a folder before or after another sibling. */
    onReorderFolder?: (folderPath: string, targetPath: string, placement: 'before' | 'after') => void;
    /** Move a folder one sibling position for keyboard and menu users. */
    onMoveFolder?: (folderPath: string, direction: 'up' | 'down') => void;
  }
): void {
  folderListEl.innerHTML = '';
  folderListEl.setAttribute('role', 'tree');

  // Determine the initial focused path for roving tabindex.
  // Preference order: explicitly set focusedPath → activeFolder → first node.
  const visiblePaths = flattenVisible(tree, view.expanded).map((node) => node.path);
  const effectiveFocused = [view.focusedPath, view.activeFolder].find((path) => path != null && visiblePaths.includes(path))
    ?? visiblePaths[0] ?? null;

  function buildNode(node: TreeNode): HTMLElement {
    const frag = templates.folderRow.content.cloneNode(true) as DocumentFragment;
    const li = frag.firstElementChild as HTMLElement;

    const btn = li.querySelector<HTMLElement>('.folder-row__btn');
    const chevronEl = li.querySelector<HTMLElement>('.folder-row__chevron');
    const nameEl = li.querySelector<HTMLElement>('.folder-row__name');
    const countEl = li.querySelector('.folder-row__count');
    const groupEl = li.querySelector<HTMLElement>('.folder-row__group');

    // ── treeitem role + ARIA attributes ─────────────────────────────────────
    li.setAttribute('role', 'treeitem');
    li.setAttribute('aria-level', String(node.depth + 1));
    li.setAttribute('aria-selected', node.path === view.activeFolder ? 'true' : 'false');
    // Roving tabindex: one 0 (focused/active), rest -1.
    li.setAttribute('tabindex', node.path === effectiveFocused ? '0' : '-1');
    if (node.path === view.activeFolder) {
      li.classList.add('is-active');
    }
    // aria-expanded only on parents (D-ARIA spec).
    if (node.isParent) {
      const isExpanded = view.expanded.has(node.path);
      li.setAttribute('aria-expanded', String(isExpanded));
    }

    // ── .folder-row__btn (non-focusable div, D-SELECTOR-STABILITY) ──────────
    if (btn) {
      btn.dataset.folderPath = node.path;
      // The Notes root has a fixed position. Every actual folder can be dragged.
      if (node.path !== '' && cb.onReorderFolder) {
        btn.draggable = true;
        btn.addEventListener('dragstart', (event: DragEvent) => {
          event.dataTransfer?.setData('application/x-jin-folder-path', node.path);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        });
        btn.addEventListener('dragend', () => btn.classList.remove('folder-row__btn--reorder-before', 'folder-row__btn--reorder-after'));
      }
      // Depth-based indent via CSS custom property.
      btn.style.setProperty('--tree-depth', String(node.depth));
      btn.style.setProperty('--tree-depth-visual', String(Math.min(node.depth, 4)));
      // Row-body click → select (fires via both mouse and programmatic .click()).
      btn.addEventListener('click', (e) => {
        // If the click originated from the chevron it has already been stopped;
        // this listener only fires for the non-chevron row body.
        e.stopPropagation();
        cb.onSelect(node.path);
      });

      // ── S4: Drop target for note drag-and-drop (D-DRAG-DATA) ────────────
      if (cb.onDropNote) {
        btn.addEventListener('dragover', (e: DragEvent) => {
          const types = Array.from(e.dataTransfer?.types ?? []);
          if (!types.includes('application/x-jin-note-id')) return;
          e.preventDefault();
          btn.classList.add('folder-row__btn--drop-target');
        });
        btn.addEventListener('dragleave', () => {
          btn.classList.remove('folder-row__btn--drop-target');
        });
        btn.addEventListener('drop', (e: DragEvent) => {
          const noteId = e.dataTransfer?.getData('application/x-jin-note-id') ?? '';
          if (!noteId) return;
          e.preventDefault();
          btn.classList.remove('folder-row__btn--drop-target');
          cb.onDropNote!(node.path, noteId);
        });
      }
      if (node.path !== '' && cb.onReorderFolder) {
        btn.addEventListener('dragover', (event: DragEvent) => {
          const types = Array.from(event.dataTransfer?.types ?? []);
          if (types.includes('application/x-jin-folder-path')) {
            event.preventDefault();
            const bounds = btn.getBoundingClientRect();
            const placement = event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
            btn.classList.toggle('folder-row__btn--reorder-before', placement === 'before');
            btn.classList.toggle('folder-row__btn--reorder-after', placement === 'after');
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
          }
        });
        btn.addEventListener('dragleave', () => btn.classList.remove('folder-row__btn--reorder-before', 'folder-row__btn--reorder-after'));
        btn.addEventListener('drop', (event: DragEvent) => {
          const sourcePath = event.dataTransfer?.getData('application/x-jin-folder-path') ?? '';
          if (!sourcePath || sourcePath === node.path) return;
          event.preventDefault();
          const bounds = btn.getBoundingClientRect();
          const placement = event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
          btn.classList.remove('folder-row__btn--reorder-before', 'folder-row__btn--reorder-after');
          cb.onReorderFolder!(sourcePath, node.path, placement);
        });
      }
    }

    // ── S5: Per-row kebab menu (D-AFFORDANCE) ────────────────────────────
    const menuBtn = li.querySelector<HTMLElement>('.folder-row__menu-btn');
    const menu = li.querySelector<HTMLElement>('.folder-row__menu');
    const menuItems = li.querySelectorAll<HTMLElement>('.folder-row__menuitem');

    if (menuBtn && menu) {
      const openMenu = () => {
        menuBtn.setAttribute('aria-expanded', 'true');
        menu.removeAttribute('hidden');
      };
      const closeMenu = () => {
        menuBtn.setAttribute('aria-expanded', 'false');
        menu.setAttribute('hidden', '');
      };

      menuBtn.addEventListener('click', (e: Event) => {
        e.stopPropagation(); // never triggers row select or chevron toggle
        const isOpen = menuBtn.getAttribute('aria-expanded') === 'true';
        if (isOpen) closeMenu(); else openMenu();
      });

      // Escape closes the menu
      li.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Escape' && menuBtn.getAttribute('aria-expanded') === 'true') {
          e.stopPropagation();
          closeMenu();
          menuBtn.focus();
        }
      });

      // Outside-click closes the menu (document-level, one per node)
      const outsideClick = (e: Event) => {
        if (!li.contains(e.target as Node)) closeMenu();
      };
      document.addEventListener('click', outsideClick);

      // Wire menuitems: [0]=Rename [1]=Delete [2]=New Subfolder
      const wireItem = (index: number, handler: (() => void) | undefined) => {
        const item = menuItems[index];
        if (item && handler) {
          item.addEventListener('click', (e: Event) => {
            e.stopPropagation();
            closeMenu();
            handler();
          });
        }
      };
      wireItem(0, cb.onRename ? () => cb.onRename!(node.path) : undefined);
      wireItem(1, cb.onDelete ? () => cb.onDelete!(node.path) : undefined);
      wireItem(2, cb.onNewSubfolder ? () => cb.onNewSubfolder!(node.path) : undefined);
      wireItem(3, cb.onMoveFolder ? () => cb.onMoveFolder!(node.path, 'up') : undefined);
      wireItem(4, cb.onMoveFolder ? () => cb.onMoveFolder!(node.path, 'down') : undefined);
    }

    // ── Chevron (parents) / leaf spacer ─────────────────────────────────────
    if (chevronEl) {
      if (!node.isParent) {
        // Leaf: clear the icon to produce an equal-width spacer for label alignment.
        const icon = chevronEl.querySelector('i');
        if (icon) icon.remove();
        chevronEl.classList.add('folder-row__chevron--leaf');
      } else {
        // Parent: chevron click toggles expand ONLY (stopPropagation → no select).
        chevronEl.addEventListener('click', (e) => {
          e.stopPropagation();
          cb.onToggle(node.path);
        });
      }
    }

    // ── Text content ─────────────────────────────────────────────────────────
    if (nameEl) {
      nameEl.textContent = node.name;
      nameEl.title = node.name;
    }
    if (countEl) countEl.textContent = node.note_count > 0 ? String(node.note_count) : '';

    // ── Children (rendered eagerly; visibility controlled by [hidden]) ───────
    if (node.isParent && node.children.length > 0 && groupEl) {
      const isExpanded = view.expanded.has(node.path);
      if (isExpanded) {
        groupEl.removeAttribute('hidden');
      } else {
        groupEl.setAttribute('hidden', '');
      }
      for (const child of node.children) {
        groupEl.appendChild(buildNode(child));
      }
    }

    return li;
  }

  for (const node of tree) {
    folderListEl.appendChild(buildNode(node));
  }
}

// ── Targeted-DOM helpers (used by controller on expand/collapse + keyboard) ───

/**
 * setTreeItemExpanded — flip aria-expanded and show/hide the child group for one
 * path, WITHOUT a full re-render (D-RERENDER targeted-DOM path).
 */
export function setTreeItemExpanded(
  container: HTMLElement,
  path: string,
  expanded: boolean
): void {
  const escapedPath = path.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const btn = container.querySelector<HTMLElement>(`.folder-row__btn[data-folder-path="${escapedPath}"]`);
  const li = btn?.closest<HTMLElement>('[role="treeitem"]');
  if (!li) return;

  li.setAttribute('aria-expanded', String(expanded));
  const group = li.querySelector<HTMLElement>('.folder-row__group');
  if (group) {
    if (expanded) {
      group.removeAttribute('hidden');
    } else {
      group.setAttribute('hidden', '');
    }
  }
}

/**
 * focusTreeItem — apply roving tabindex + DOM focus to a single treeitem by path.
 *
 * Resets all treeitems in the container to tabindex=-1, then sets the target
 * treeitem to tabindex=0 and calls .focus(). Safe to call with paths that are
 * currently visible (inside a non-hidden group).
 */
export function focusTreeItem(container: HTMLElement, path: string): void {
  // Reset all treeitems.
  container.querySelectorAll<HTMLElement>('[role="treeitem"]').forEach((item) => {
    item.setAttribute('tabindex', '-1');
  });

  // Focus the target.
  const escapedPath = path.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const btn = container.querySelector<HTMLElement>(`.folder-row__btn[data-folder-path="${escapedPath}"]`);
  const li = btn?.closest<HTMLElement>('[role="treeitem"]');
  if (li) {
    li.setAttribute('tabindex', '0');
    li.focus();
  }
}

// ── Legacy flat folder list (kept as thin alias for backward compatibility) ───

/** @deprecated Use renderFolderTree with a pre-built TreeNode tree instead. */
export function renderFolderRail(
  folderListEl: HTMLElement,
  templates: NotesTemplates,
  folders: FolderDto[],
  activeFolder: string | undefined,
  onSelect: (path: string) => void
): void {
  // Thin shim: build a flat tree (no hierarchy) and render it.
  folderListEl.innerHTML = '';
  folderListEl.setAttribute('role', 'tree');

  for (const folder of folders) {
    const frag = templates.folderRow.content.cloneNode(true) as DocumentFragment;
    const li = frag.firstElementChild as HTMLElement;
    const btn = li.querySelector<HTMLElement>('.folder-row__btn');
    const nameEl = li.querySelector('.folder-row__name');
    const countEl = li.querySelector('.folder-row__count');
    const chevronEl = li.querySelector<HTMLElement>('.folder-row__chevron');

    li.setAttribute('role', 'treeitem');
    li.setAttribute('aria-selected', folder.path === activeFolder ? 'true' : 'false');
    li.setAttribute('tabindex', '-1');
    if (folder.path === activeFolder) li.classList.add('is-active');

    if (btn) {
      btn.dataset.folderPath = folder.path;
      btn.addEventListener('click', () => onSelect(folder.path));
    }
    if (chevronEl) {
      const icon = chevronEl.querySelector('i');
      if (icon) icon.remove();
      chevronEl.classList.add('folder-row__chevron--leaf');
    }
    if (nameEl) nameEl.textContent = folder.name;
    if (countEl) countEl.textContent = folder.note_count > 0 ? String(folder.note_count) : '';

    folderListEl.appendChild(li);
  }
}

// ── List rendering ────────────────────────────────────────────────────────────

/**
 * renderNotesList — populate the notes list with the given notes.
 *
 * - Clears existing rows.
 * - Clones the note-row <template> for each note.
 * - Renders title, status badge (text + glyph, never color-only), and tags.
 * - Shows the empty state when notes is empty.
 * - Fires onNavigate when a row is activated.
 */
export function renderNotesList(
  el: NotesViewElements,
  templates: NotesTemplates,
  notes: NoteDto[],
  onNavigate: BrowseNavigateCallback,
  options: { showFolder?: boolean; tagNames?: Record<string, string>; tagColors?: Record<string, string>; onRestoreDeleted?: (note: NoteDto) => void; contextMenu?: NoteContextMenuOptions } = {}
): void {
  el.list.innerHTML = '';

  if (notes.length === 0) {
    showListEmptyState(el);
    return;
  }

  el.emptyState.classList.add('hidden');
  el.list.classList.remove('hidden');

  for (const note of notes) {
    el.list.appendChild(buildNoteRow(templates, note, onNavigate, options));
  }
}

// ── Detail rendering ──────────────────────────────────────────────────────────

/**
 * renderNoteDetail — populate the note detail panel with the given note.
 *
 * Renders:
 *   - Title, status badge
 *   - Tags list
 *   - Body (raw text of body_markdown — safe, no script execution)
 *   - Outgoing links (navigable)
 *   - Incoming backlinks (navigable)
 *
 * All link/backlink items are rendered with id + label visible
 * and clicking fires onNavigate so they are reachable.
 */
/**
 * renderNoteDetail — populate the note detail panel with the given note.
 *
 * Apple-Notes-style layout (post-restyle):
 *   detailContent (flex column)
 *   ├── title (.browse-detail__title, flex-shrink:0)
 *   └── bodyEl (.note-detail__body, flex:1) — receives the mountEditor output:
 *       ├── .cm-toolbar (formatting toolbar, flex-shrink:0)
 *       ├── .cm-scroll-region (flex:1; overflow-y:auto)
 *       │   ├── .browse-detail__meta     ← prepended here (status + tags)
 *       │   ├── .cm-editor-wrapper       ← CM6 source editor
 *       │   ├── .cm-reading-wrapper      ← sanitized reading view
 *       │   ├── .browse-detail__links-section (outgoing links, if any)
 *       │   ├── .browse-detail__links-section (backlinks, if any)
 *       │   └── .browse-detail__actions  (attach/link buttons, if any)
 *       └── .cm-footer (stats + save status, flex-shrink:0)
 *
 * Returns an EditorHandle for the mounted CM6 editor so the controller can
 * flush, destroy, and inspect the editor (caret-safe autosave pattern, §5 spec).
 */
export function renderNoteDetail(
  el: NotesViewElements,
  templates: NotesTemplates,
  note: NoteDto,
  onNavigate: BrowseNavigateCallback,
  onAttach?: (noteId: string, targetId: string) => void,
  onLink?: (sourceId: string, targetId: string) => void,
  onSave?: (body: string) => Promise<void>,
  onTitleSave?: (newTitle: string) => Promise<void>,
  onAddAttachment?: (noteId: string) => void,
  onImportImage?: (name: string, bytes: number[]) => Promise<string | null>,
  onHistory?: (noteId: string) => void,
  onTagsChange?: (add: string[], remove: string[]) => Promise<void>,
  onCreateTask?: (excerpt: string) => void,
  onDelete?: (noteId: string) => void,
  onArchiveToggle?: (noteId: string, archived: boolean) => void,
  tagNames?: Record<string, string>,
  tagColors?: Record<string, string>,
): EditorHandle {
  el.detailContent.innerHTML = '';

  // ── Title row (title input + status badge, fixed above the scroll region) ─
  // Gap-B fix: wraps the title input and status badge in a .browse-detail__title-row
  // flex container so the badge sits right-aligned beside the title, above the
  // scroll region, rather than inside it.
  // NN-1: inline-editable input. XSS-safe via .value (never innerHTML).
  // Keeps .browse-detail__title class so existing selectors/tests stay valid.
  const titleRowEl = document.createElement('div');
  titleRowEl.className = 'browse-detail__title-row';

  const titleEl = document.createElement('textarea');
  titleEl.rows = 1;
  titleEl.className = `browse-detail__title browse-detail__title--input jin-title-field ${NOTES_DOCUMENT_TITLE_CLASS} text-title2`;
  titleEl.value = note.title;
  titleEl.placeholder = 'Untitled';
  titleEl.setAttribute('aria-label', 'Note title');
  titleEl.setAttribute('aria-multiline', 'true');
  titleRowEl.appendChild(titleEl);

  // ── Status badge (title row, right-aligned via flex) ─────────────────────
  // has-tooltip: item-4 — hover/focus tooltip balloon explaining the status.
  // Moved out of metaEl/scroll-region so it renders on the title row (Gap-B fix).
  const statusEl = document.createElement('button');
  statusEl.type = 'button';
  statusEl.className = 'note-detail__status';
  statusEl.dataset.noteStatus = note.status.toLowerCase();
  const label = noteStatusLabel(note.status);
  const tooltip = noteStatusTooltip(note.status);
  statusEl.setAttribute('aria-label', tooltip);
  statusEl.setAttribute('aria-expanded', 'false');

  const statusIconEl = document.createElement('i');
  statusIconEl.className = 'note-detail__status-icon';
  statusIconEl.setAttribute('data-lucide', noteStatusGlyph(note.status));
  statusIconEl.setAttribute('aria-hidden', 'true');

  const statusLabelEl = document.createElement('span');
  statusLabelEl.className = 'note-detail__status-label';
  statusLabelEl.textContent = label;

  const statusInfoEl = document.createElement('span');
  statusInfoEl.className = 'note-detail__status-info';
  statusInfoEl.id = `jin-note-status-info-${++statusInfoSequence}`;
  statusInfoEl.setAttribute('role', 'tooltip');
  statusInfoEl.textContent = tooltip;
  statusEl.setAttribute('aria-describedby', statusInfoEl.id);

  statusEl.appendChild(statusIconEl);
  statusEl.appendChild(statusLabelEl);
  statusEl.appendChild(statusInfoEl);

  const closeStatusInfo = (): void => {
    statusEl.classList.remove('is-explaining');
    statusEl.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', closeStatusInfoOnOutsidePress);
  };
  const closeStatusInfoOnOutsidePress = (event: PointerEvent): void => {
    if (!statusEl.contains(event.target as Node)) closeStatusInfo();
  };
  statusEl.addEventListener('click', () => {
    statusEl.classList.remove('suppress-focus-info');
    const opening = !statusEl.classList.contains('is-explaining');
    closeStatusInfo();
    if (opening) {
      statusEl.classList.add('is-explaining');
      statusEl.setAttribute('aria-expanded', 'true');
      document.addEventListener('pointerdown', closeStatusInfoOnOutsidePress);
    }
  });
  statusEl.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    statusEl.classList.add('suppress-focus-info');
    closeStatusInfo();
  });
  statusEl.addEventListener('blur', () => {
    statusEl.classList.remove('suppress-focus-info');
    closeStatusInfo();
  });

  // Title save wiring (D-TITLE-SAVE-TRIGGER):
  //   blur + Enter commit (dirty-check vs baseline; committing guard prevents double-save).
  //   Escape reverts to baseline; blur that follows is a dirty-check no-op.
  //   On error: baseline NOT advanced → retry on next blur.
  let titleBaseline = note.title;
  let committing = false;

  titleEl.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      titleEl.blur();
    } else if (e.key === 'Escape') {
      titleEl.value = titleBaseline;
      e.preventDefault();
      titleEl.blur();
    }
  });

  const intrinsicTitleSize = typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content');
  const resizeTitle = (): void => {
    // Browsers with intrinsic textarea sizing track font metrics and wrapping
    // through an accessibility-scale transition without an observer race.
    if (intrinsicTitleSize) {
      titleEl.style.height = '';
      return;
    }
    titleEl.style.height = 'auto';
    titleEl.style.height = `${titleEl.scrollHeight}px`;
  };
  titleEl.addEventListener('input', resizeTitle);
  const titleResizeFrame = requestAnimationFrame(resizeTitle);
  // Re-measure wrapping when the field width or root text scale changes. Width
  // only avoids a ResizeObserver loop from our own height adjustment.
  let titleResizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    let lastWidth = -1;
    titleResizeObserver = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      if (Math.abs(width - lastWidth) < 0.5) return;
      lastWidth = width;
      resizeTitle();
    });
    titleResizeObserver.observe(titleEl);
  }
  // For older WebKit builds, observe an independent font-metric box. Its
  // natural height changes only after the scaled font has actually settled.
  let titleFontObserver: ResizeObserver | null = null;
  if (!intrinsicTitleSize && typeof ResizeObserver !== 'undefined') {
    const probe = document.createElement('span');
    probe.className = 'browse-detail__title-scale-probe';
    probe.textContent = 'M';
    probe.setAttribute('aria-hidden', 'true');
    titleRowEl.appendChild(probe);
    titleFontObserver = new ResizeObserver(resizeTitle);
    titleFontObserver.observe(probe);
  }
  let titleScaleFrame = 0;
  const titleScaleObserver = new MutationObserver(() => {
    cancelAnimationFrame(titleScaleFrame);
    titleScaleFrame = requestAnimationFrame(resizeTitle);
  });
  titleScaleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-text-scale', 'style'] });

  titleEl.addEventListener('blur', () => {
    if (committing) return;
    const newTitle = titleEl.value;
    if (newTitle === titleBaseline) return; // dirty-check: no-op if unchanged
    committing = true;
    void (onTitleSave ? onTitleSave(newTitle) : Promise.resolve())
      .then(() => {
        titleBaseline = newTitle; // advance baseline only on success
      })
      .catch(() => {
        // on error: keep input value, do NOT advance baseline (retry on next blur)
      })
      .finally(() => {
        committing = false;
      });
  });

  // ── Tags (quiet metadata in the document header, never in prose flow) ────
  // Status badge is now in the title row; only tags live in metaEl.
  const metaEl = document.createElement('div');
  metaEl.className = 'browse-detail__meta';
  const tagsEl = document.createElement('div');
  tagsEl.className = 'note-detail__tags text-caption1';
  tagsEl.setAttribute('role', 'group');
  const tagsHeading = document.createElement('strong');
  tagsHeading.className = 'note-detail__tags-heading';
  tagsHeading.textContent = 'Tags';
  const chips = document.createElement('div');
  chips.className = 'note-detail__tag-chips';
  const emptyTags = document.createElement('p');
  emptyTags.className = 'note-detail__tag-empty';
  emptyTags.textContent = 'No tags on this note.';
  const tagForm = document.createElement('div');
  tagForm.className = 'note-detail__tag-form';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'note-detail__tag-input';
  input.placeholder = 'Add tag';
  input.setAttribute('aria-label', 'Add tag');
  const addTagButton = document.createElement('button');
  addTagButton.type = 'button';
  addTagButton.className = 'note-detail__tag-add btn-secondary';
  addTagButton.textContent = 'Add';
  const cancelRename = document.createElement('button');
  cancelRename.type = 'button';
  cancelRename.className = 'note-detail__tag-cancel btn-secondary hidden';
  cancelRename.textContent = 'Cancel rename';
  const tagError = document.createElement('p');
  tagError.className = 'note-detail__tag-error hidden';
  tagError.setAttribute('role', 'alert');
  tagForm.append(input, addTagButton, cancelRename);
  tagsEl.append(tagsHeading, chips, emptyTags, tagForm, tagError);
  metaEl.append(tagsEl);
  let tagsDestroyed = false;
  let tagPending = false;
  let tagTrigger: HTMLButtonElement | null = null;
  let disposeTooltips = () => {};
  const updateTagTrigger = (): void => {
    tagTrigger?.setAttribute('aria-label', `Manage tags${note.tags.length ? ` (${note.tags.length})` : ''}`);
  };
  const resetRename = (): void => {
    delete input.dataset.replaceTag;
    input.value = '';
    input.placeholder = 'Add tag';
    input.setAttribute('aria-label', 'Add tag');
    addTagButton.textContent = 'Add';
    cancelRename.classList.add('hidden');
  };
  const mutateTags = async (add: string[], remove: string[], restore: 'input' | 'chip'): Promise<void> => {
    if (tagPending || tagsDestroyed || !onTagsChange) return;
    tagPending = true;
    input.disabled = true;
    addTagButton.disabled = true;
    chips.querySelectorAll<HTMLButtonElement>('button').forEach(button => { button.disabled = true; });
    tagError.classList.add('hidden');
    try {
      await onTagsChange(add, remove);
      if (tagsDestroyed) return;
      note.tags = note.tags.filter(value => !remove.includes(value));
      for (const value of add) if (!note.tags.includes(value)) note.tags.push(value);
      resetRename();
      renderTags();
      positionTagPopover();
      updateTagTrigger();
      input.disabled = false;
      addTagButton.disabled = false;
      if (metaEl.classList.contains('is-open')) {
        if (restore === 'input') input.focus({ preventScroll: true });
        else (chips.querySelector<HTMLButtonElement>('button') ?? input).focus({ preventScroll: true });
      }
    } catch {
      if (!tagsDestroyed) {
        tagError.textContent = 'Could not update tags. Try again.';
        tagError.classList.remove('hidden');
        input.disabled = false;
        if (metaEl.classList.contains('is-open')) input.focus({ preventScroll: true });
      }
    } finally {
      tagPending = false;
      if (!tagsDestroyed) {
        input.disabled = false;
        addTagButton.disabled = false;
        chips.querySelectorAll<HTMLButtonElement>('button').forEach(button => { button.disabled = false; });
      }
    }
  };
  const renderTags = (): void => {
    chips.replaceChildren();
    tagsEl.setAttribute('aria-label', note.tags.length ? `Tags: ${note.tags.join(', ')}` : 'No tags');
    emptyTags.hidden = note.tags.length > 0;
    for (const tag of note.tags) {
      const group = document.createElement('span');
      group.className = 'note-detail__tag-group';
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'note-detail__tag-chip';
      const tagName = tagNames?.[tag] ?? tag;
      chip.textContent = `#${tagName}`;
      chip.dataset.tagSlug = tag;
      chip.dataset.color = tagColors?.[tag] ?? 'accent';
      if (/^#[\da-f]{6}$/i.test(chip.dataset.color)) chip.style.setProperty('--tag-color', chip.dataset.color);
      chip.setAttribute('aria-label', `Rename tag ${tagName}`);
      chip.addEventListener('click', () => {
        input.value = tag;
        input.dataset.replaceTag = tag;
        input.placeholder = 'Rename tag';
        input.setAttribute('aria-label', `Rename tag ${tagName}`);
        addTagButton.textContent = 'Save';
        cancelRename.classList.remove('hidden');
        input.focus();
        input.select();
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'note-detail__tag-remove';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Remove tag ${tagName}`);
      remove.addEventListener('click', () => { void mutateTags([], [tag], 'chip'); });
      group.append(chip, remove);
      chips.append(group);
    }
  };
  const submitTag = (): void => {
    if (tagPending) return;
    const tag = input.value.trim().replace(/^#/, '');
    const replace = input.dataset.replaceTag;
    if (!tag || (note.tags.includes(tag) && tag !== replace)) return;
    if (tag === replace) { resetRename(); input.focus(); return; }
    void mutateTags([tag], replace ? [replace] : [], 'input');
  };
  addTagButton.addEventListener('click', submitTag);
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    submitTag();
  });
  cancelRename.addEventListener('click', () => { resetRename(); input.focus(); });
  renderTags();
  const positionTagPopover = (): void => {
    if (!tagTrigger || !metaEl.classList.contains('is-open')) return;
    const anchor = tagTrigger.getBoundingClientRect();
    const viewportWidth = Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth, window.visualViewport?.width ?? Infinity);
    const width = Math.min(320, viewportWidth - 16);
    tagsEl.style.inlineSize = `${width}px`;
    const topSpace = anchor.top - 8;
    const bottomSpace = window.innerHeight - anchor.bottom - 8;
    const below = bottomSpace >= Math.min(280, tagsEl.scrollHeight) || bottomSpace >= topSpace;
    const available = Math.max(80, (below ? bottomSpace : topSpace) - 8);
    tagsEl.style.maxBlockSize = `${available}px`;
    tagsEl.style.insetInlineStart = `${Math.max(8, Math.min(viewportWidth - width - 8, anchor.right - width))}px`;
    tagsEl.style.insetBlockStart = below
      ? `${anchor.bottom + 6}px`
      : `${Math.max(8, anchor.top - Math.min(tagsEl.scrollHeight, available) - 6)}px`;
  };
  const closeTags = (restoreFocus = false): void => {
    metaEl.classList.remove('is-open');
    tagsEl.classList.remove('is-floating');
    metaEl.append(tagsEl);
    tagTrigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      const menu = tagTrigger?.closest<HTMLDetailsElement>('.notes-detail__action-menu');
      if (menu) menu.open = true;
      tagTrigger?.focus({ preventScroll: true });
    }
  };
  const onTagOutside = (event: PointerEvent): void => {
    if (metaEl.classList.contains('is-open') && !tagsEl.contains(event.target as Node) && !tagTrigger?.contains(event.target as Node)) closeTags();
  };
  const onTagEscape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !metaEl.classList.contains('is-open')) return;
    event.preventDefault();
    event.stopPropagation();
    closeTags(true);
  };
  document.addEventListener('pointerdown', onTagOutside);
  document.addEventListener('keydown', onTagEscape, true);
  window.addEventListener('resize', positionTagPopover);
  window.addEventListener('scroll', positionTagPopover, true);

  // ── Body — CM6 source editor (S1/S2/S3 of spec) ─────────────────────────
  // mountEditor creates: formatting toolbar + scroll region + stats footer.
  // The scroll region exposes the .cm-scroll-region element so we can
  // inject tags above the editor and links/actions below it.
  const bodyEl = document.createElement('div');
  bodyEl.className = 'note-detail__body';
  const editorHandle = mountEditor(bodyEl, {
    doc: note.body_markdown ?? '',
    onSave: onSave ?? (async () => {}),
    onAddAttachment: () => onAddAttachment?.(note.id),
    onImportImage,
    onCreateTask,
  });
  const destroyEditor = editorHandle.destroy.bind(editorHandle);
  const toolbar = bodyEl.querySelector<HTMLElement>('.cm-toolbar');
  editorHandle.destroy = (): void => {
    disposeTooltips();
    tagsEl.remove();
    tagsDestroyed = true;
    document.removeEventListener('pointerdown', onTagOutside);
    document.removeEventListener('keydown', onTagEscape, true);
    window.removeEventListener('resize', positionTagPopover);
    window.removeEventListener('scroll', positionTagPopover, true);
    cancelAnimationFrame(titleResizeFrame);
    cancelAnimationFrame(titleScaleFrame);
    titleResizeObserver?.disconnect();
    titleResizeObserver = null;
    titleFontObserver?.disconnect();
    titleFontObserver = null;
    titleScaleObserver.disconnect();
    closeStatusInfo();
    // The full Notes shell hosts this existing node outside mountEditor's parent.
    toolbar?.remove();
    destroyEditor();
  };

  // Title and body are one writing flow: Enter commits the title and moves into
  // the document; ArrowDown at its end does the same without re-mounting CM6.
  titleEl.addEventListener('keydown', (event) => {
    const atEnd = titleEl.selectionStart === titleEl.value.length && titleEl.selectionEnd === titleEl.value.length;
    if (event.key === 'Enter' || (event.key === 'ArrowDown' && atEnd)) {
      event.preventDefault();
      titleEl.blur();
      editorHandle.focus();
    }
  });

  // Get the scroll region created by mountEditor; fall back to bodyEl.
  const scrollRegion = bodyEl.querySelector('.cm-scroll-region') ?? bodyEl;

  // Keep the existing editor toolbar in fixed document chrome. Test/compact
  // callers without the full Notes header retain the original fallback.
  const formattingSlot = el.detailPanel.querySelector<HTMLElement>('.notes-detail-pane__formatting');
  if (toolbar) (formattingSlot ?? el.detailContent).appendChild(toolbar);
  el.detailContent.appendChild(bodyEl);
  // Title is part of the same scrollable writing surface as the body.  The
  // toolbar stays above it as document chrome; tags live in their popover.
  scrollRegion.insertBefore(titleRowEl, scrollRegion.firstChild);

  // ── Outgoing links (appended into scroll region, after the editor) ────────
  if (note.links.length > 0) {
    const linksSection = buildLinksSection('Links', note.links, templates, onNavigate, note.outgoing_links ?? []);
    linksSection.classList.add('note-detail__outgoing');
    scrollRegion.appendChild(linksSection);
  }

  // ── Incoming backlinks ────────────────────────────────────────────────────
  if (note.backlinks.length > 0) {
    const backlinksSection = buildBacklinksSection('Backlinks', note.backlinks, templates, onNavigate);
    scrollRegion.appendChild(backlinksSection);
  }

  // ── Note actions — one labelled, calm header menu ─────────────────────────
  // When el.detailActions is present (Notes view), populate it with icon-only
  // ghost buttons (`.cm-toolbar__btn`) with hover/focus tooltip balloons.
  // The old full-width pill buttons appended to the scroll region are replaced.
  // Callbacks are unchanged: onAttach dispatches open-attach, onLink open-link.
  if ((onAttach || onLink || onAddAttachment || onHistory || onTagsChange || onDelete || onArchiveToggle) && el.detailActions) {
    el.detailActions.innerHTML = '';
    el.detailActions.appendChild(statusEl);

    const actionMenu = document.createElement('details');
    actionMenu.className = 'notes-detail__action-menu';
    const actionTrigger = document.createElement('summary');
    actionTrigger.className = 'notes-detail__action-menu-trigger';
    actionTrigger.setAttribute('aria-label', 'Note actions');
    actionTrigger.title = 'Note actions';
    const actionMenuIcon = document.createElement('i');
    actionMenuIcon.setAttribute('data-lucide', 'ellipsis-vertical');
    actionMenuIcon.setAttribute('aria-hidden', 'true');
    const actionMenuLabel = document.createElement('span');
    actionMenuLabel.textContent = 'Actions';
    actionTrigger.append(actionMenuIcon, actionMenuLabel);
    const actionPanel = document.createElement('div');
    actionPanel.className = 'notes-detail__action-menu-panel';
    actionPanel.setAttribute('role', 'group');
    actionPanel.setAttribute('aria-label', 'Note actions');
    const makeGroup = (label: string): HTMLDivElement => {
      const group = document.createElement('div');
      group.className = 'notes-detail__action-menu-group';
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', label);
      actionPanel.append(group);
      return group;
    };
    const makeAction = (group: HTMLElement, icon: string, label: string, run: () => void, dangerous = false, accessibleLabel = label): HTMLButtonElement => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `notes-detail__action-menu-item${dangerous ? ' notes-detail__action-menu-item--danger' : ''}`;
      button.setAttribute('aria-label', accessibleLabel);
      const actionIcon = document.createElement('i');
      actionIcon.setAttribute('data-lucide', icon);
      actionIcon.setAttribute('aria-hidden', 'true');
      const actionLabel = document.createElement('span');
      actionLabel.textContent = label;
      button.append(actionIcon, actionLabel);
      button.addEventListener('click', () => {
        actionMenu.open = false;
        // Returning to the named trigger avoids a keyboard user being dropped
        // on document.body when an action closes this disclosure.
        actionTrigger.focus({ preventScroll: true });
        run();
      });
      group.append(button);
      return button;
    };
    const organize = makeGroup('Organize');
    const connect = makeGroup('Connect');
    const lifecycle = makeGroup('Manage');
    // Tags retain their custom picker but live with the other organizational
    // commands instead of competing with the writing tools.
    const tagsButton = document.createElement('button');
    tagsButton.type = 'button';
    tagsButton.className = 'notes-detail__action-menu-item';
    tagsButton.setAttribute('aria-label', `Manage tags${note.tags.length ? ` (${note.tags.length})` : ''}`);
    tagsButton.setAttribute('data-tooltip', 'Manage tags');
    tagsButton.setAttribute('aria-expanded', 'false');
    const tagsIcon = document.createElement('i');
    tagsIcon.setAttribute('data-lucide', 'tag');
    tagsIcon.setAttribute('aria-hidden', 'true');
    const tagsLabel = document.createElement('span');
    tagsLabel.textContent = 'Tags';
    tagsButton.append(tagsIcon, tagsLabel);
    tagsButton.addEventListener('click', () => {
      // The tag picker is its own floating workspace. Close the action menu so
      // keyboard focus does not remain in a hidden, competing disclosure.
      actionMenu.open = false;
      tagTrigger = tagsButton;
      const open = metaEl.classList.toggle('is-open');
      tagsButton.setAttribute('aria-expanded', String(open));
      if (open) {
        tagsEl.classList.add('is-floating');
        document.body.append(tagsEl);
        positionTagPopover();
        input.focus();
      } else closeTags();
    });
    organize.appendChild(tagsButton);
    if (onAttach) makeAction(connect, 'link', 'Attach to event', () => onAttach(note.id, ''), false, `Attach “${noteDisplayTitle(note.title)}” to an event`);
    if (onLink) makeAction(connect, 'git-branch', 'Connect note', () => onLink(note.id, ''));
    if (onHistory) {
      const historyAction = makeAction(lifecycle, 'history', 'History', () => onHistory(note.id), false, 'Review note history');
      // Kept for existing controller integrations that locate the history entry
      // by its compact tooltip label.
      historyAction.dataset.tooltip = 'History';
    }
    if (onArchiveToggle) {
      const archived = note.status === 'archived';
      makeAction(lifecycle, 'archive', archived ? 'Restore' : 'Archive', () => onArchiveToggle(note.id, archived), false, archived ? 'Restore note from archive' : 'Archive note');
    }
    if (onDelete) makeAction(lifecycle, 'trash-2', 'Delete', () => onDelete(note.id), true, `Delete “${noteDisplayTitle(note.title)}”`);
    actionMenu.append(actionTrigger, actionPanel);
    actionMenu.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      actionMenu.open = false;
      actionTrigger.focus();
    });
    const closeActionMenuOnOutsidePointer = (event: PointerEvent): void => {
      if (!actionMenu.contains(event.target as Node)) actionMenu.open = false;
    };
    document.addEventListener('pointerdown', closeActionMenuOnOutsidePointer);
    const previousDestroy = editorHandle.destroy.bind(editorHandle);
    editorHandle.destroy = (): void => {
      document.removeEventListener('pointerdown', closeActionMenuOnOutsidePointer);
      previousDestroy();
    };
    el.detailActions.append(actionMenu, metaEl);
    initIcons(el.detailActions);
    disposeTooltips = installNotesTooltips(el.detailPanel);
  } else {
    // Rendering helpers are also used outside the full Notes shell in tests and
    // previews; keep this truthful metadata reachable in that minimal host.
    titleRowEl.append(statusEl, metaEl);
  }

  return editorHandle;
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/** One viewport-clamped, inert tooltip for the current Notes detail host. */
function installNotesTooltips(root: HTMLElement): () => void {
  const tooltip = document.createElement('div');
  tooltip.className = 'notes-anchored-tooltip';
  tooltip.role = 'tooltip';
  tooltip.id = `jin-notes-tooltip-${++statusInfoSequence}`;
  tooltip.hidden = true;
  document.body.append(tooltip);
  let anchor: HTMLElement | null = null;
  let previousDescription: string | null = null;
  const position = (): void => {
    if (!anchor || tooltip.hidden) return;
    const rect = anchor.getBoundingClientRect();
    const tip = tooltip.getBoundingClientRect();
    const x = Math.max(8, Math.min(window.innerWidth - tip.width - 8, rect.left + rect.width / 2 - tip.width / 2));
    const below = rect.bottom + tip.height + 8 <= window.innerHeight;
    tooltip.style.left = `${x}px`;
    tooltip.style.top = `${below ? rect.bottom + 5 : Math.max(8, rect.top - tip.height - 5)}px`;
  };
  const hide = (): void => {
    if (anchor) {
      if (previousDescription === null) anchor.removeAttribute('aria-describedby');
      else anchor.setAttribute('aria-describedby', previousDescription);
    }
    anchor = null;
    tooltip.hidden = true;
  };
  const show = (target: EventTarget | null): void => {
    const node = target instanceof Element ? target.closest<HTMLElement>('.has-tooltip[data-tooltip]') : null;
    if (!node || !root.contains(node)) return;
    if (anchor === node) { position(); return; }
    hide();
    anchor = node;
    previousDescription = node.getAttribute('aria-describedby');
    node.setAttribute('aria-describedby', previousDescription ? `${previousDescription} ${tooltip.id}` : tooltip.id);
    tooltip.textContent = node.dataset.tooltip ?? '';
    tooltip.hidden = false;
    position();
  };
  const onOver = (event: Event): void => show(event.target);
  const onOut = (event: Event): void => {
    if (!anchor || !(event.target instanceof Node) || !anchor.contains(event.target)) return;
    const related = (event as FocusEvent | PointerEvent).relatedTarget;
    if (related instanceof Node && anchor.contains(related)) return;
    hide();
  };
  const onEscape = (event: KeyboardEvent): void => { if (event.key === 'Escape') hide(); };
  root.addEventListener('pointerover', onOver);
  root.addEventListener('pointerout', onOut);
  root.addEventListener('focusin', onOver);
  root.addEventListener('focusout', onOut);
  document.addEventListener('keydown', onEscape, true);
  window.addEventListener('resize', position);
  window.addEventListener('scroll', position, true);
  return () => {
    root.removeEventListener('pointerover', onOver);
    root.removeEventListener('pointerout', onOut);
    root.removeEventListener('focusin', onOver);
    root.removeEventListener('focusout', onOut);
    document.removeEventListener('keydown', onEscape, true);
    window.removeEventListener('resize', position);
    window.removeEventListener('scroll', position, true);
    hide();
    tooltip.remove();
  };
}

function buildNoteRow(
  templates: NotesTemplates,
  note: NoteDto,
  onNavigate: BrowseNavigateCallback,
  options: { showFolder?: boolean; tagNames?: Record<string, string>; tagColors?: Record<string, string>; onRestoreDeleted?: (note: NoteDto) => void; contextMenu?: NoteContextMenuOptions } = {}
): HTMLElement {
  const frag = templates.noteRow.content.cloneNode(true) as DocumentFragment;
  const row = frag.firstElementChild as HTMLElement;

  const btnEl = row.querySelector('.browse-row__inner') as HTMLElement | null;
  const titleEl = row.querySelector('.browse-row__title');
  const statusIconEl = row.querySelector('.note-row__status-icon');
  const statusLabelEl = row.querySelector('.note-row__status-label');
  const statusBadgeEl = row.querySelector('.note-row__status') as HTMLElement | null;
  const tagsEl = row.querySelector('.note-row__tags');
  // S3: Apple-Notes list row additions
  const snippetEl = row.querySelector('.note-row__snippet');
  const dateEl = row.querySelector('.note-row__date');
  const folderEl = row.querySelector('.note-row__folder');

  if (btnEl) {
    btnEl.dataset.noteId = note.id;
    // S4: store current folder so the drop-target same-folder guard can read it.
    btnEl.dataset.noteFolder = note.folder_path ?? '';
    // NN-1: use noteDisplayTitle so empty titles show "Untitled" in the list and aria-label.
    btnEl.setAttribute('aria-label', `${noteDisplayTitle(note.title)}${options.showFolder && note.folder_path ? `, ${note.folder_path}` : ''}`);
    // S4: make note rows draggable (D-DRAG-DATA)
    btnEl.setAttribute('draggable', 'true');
    btnEl.addEventListener('dragstart', (e: DragEvent) => {
      guardNativeDrag(btnEl);
      if (e.dataTransfer) {
        e.dataTransfer.setData('application/x-jin-note-id', note.id);
        e.dataTransfer.setData('text/plain', note.id);
        e.dataTransfer.effectAllowed = 'move';
      }
    });
    btnEl.addEventListener('click', () => {
      if (note.status === 'deleted' && options.onRestoreDeleted) return;
      onNavigate('notes', note.id);
    });
    btnEl.addEventListener('contextmenu', (event: MouseEvent) => {
      openNoteContextMenu({ event, note, target: btnEl, options: options.contextMenu });
    });
    btnEl.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      openNoteContextMenu({ event, note, target: btnEl, options: options.contextMenu });
    });
  }

  if (note.status === 'deleted' && options.onRestoreDeleted) {
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'note-row__restore jin-control';
    restore.textContent = 'Restore';
    restore.setAttribute('aria-label', `Restore “${noteDisplayTitle(note.title)}”`);
    restore.addEventListener('click', () => options.onRestoreDeleted?.(note));
    row.append(restore);
  }

  // NN-1: use noteDisplayTitle so empty titles show "Untitled" in the list row.
  if (titleEl) titleEl.textContent = noteDisplayTitle(note.title);

  // #3: every note is "active" by default — showing the badge on every row is noise.
  //     Only render the status badge for non-active states (archived, etc.).
  if (note.status === 'active') {
    if (statusBadgeEl) statusBadgeEl.hidden = true;
  } else {
    const lbl = noteStatusLabel(note.status);
    if (statusBadgeEl) statusBadgeEl.setAttribute('aria-label', `Status: ${lbl}`);
    if (statusIconEl) statusIconEl.setAttribute('data-lucide', noteStatusGlyph(note.status));
    if (statusLabelEl) statusLabelEl.textContent = lbl;
  }

  if (tagsEl) {
    tagsEl.replaceChildren();
    for (const tag of note.tags) {
      const chip = document.createElement('span');
      chip.className = 'note-row__tag-chip';
      chip.textContent = `#${options.tagNames?.[tag] ?? tag}`;
      chip.dataset.color = options.tagColors?.[tag] ?? 'accent';
      if (/^#[\da-f]{6}$/i.test(chip.dataset.color)) chip.style.setProperty('--tag-color', chip.dataset.color);
      tagsEl.append(chip);
    }
    tagsEl.setAttribute('aria-label', note.tags.length > 0 ? `Tags: ${note.tags.join(', ')}` : '');
  }

  // S3: populate snippet (textContent = XSS-safe) and formatted date.
  if (snippetEl) {
    snippetEl.textContent = note.excerpt?.trim() || 'No preview';
    snippetEl.classList.toggle('is-empty', !note.excerpt?.trim());
  }
  if (dateEl) {
    dateEl.textContent = formatNoteDate(note.updated);
    dateEl.setAttribute('datetime', note.updated);
  }
  if (folderEl) {
    folderEl.textContent = options.showFolder ? note.folder_path || 'Notes' : '';
    folderEl.setAttribute('title', folderEl.textContent ?? '');
    folderEl.toggleAttribute('hidden', !options.showFolder);
  }

  return row;
}

/**
 * buildLinksSection — builds a "Links" section with navigable link items (outgoing edges).
 */
function buildLinksSection(
  heading: string,
  links: LinkDto[],
  templates: NotesTemplates,
  onNavigate: BrowseNavigateCallback,
  resolved: OutgoingLinkDto[] = [],
): HTMLElement {
  const section = document.createElement('section');
  section.className = 'browse-detail__links-section';
  section.setAttribute('aria-label', heading);

  const h3 = document.createElement('h3');
  h3.className = 'browse-detail__links-heading text-subheadline';
  h3.textContent = heading;
  section.appendChild(h3);

  const ul = document.createElement('ul');
  ul.className = 'browse-detail__links-list';
  ul.setAttribute('role', 'list');

  for (const link of links) {
    ul.appendChild(buildLinkItem(link, templates, onNavigate, resolved.find(target => target.target_id === link.target && target.edge_type === link.edge_type)));
  }

  section.appendChild(ul);
  return section;
}

/**
 * buildBacklinksSection — builds a "Backlinks" section with navigable backlink items (incoming edges).
 */
function buildBacklinksSection(
  heading: string,
  backlinks: BacklinkDto[],
  templates: NotesTemplates,
  onNavigate: BrowseNavigateCallback
): HTMLElement {
  const section = document.createElement('section');
  section.className = 'browse-detail__links-section';
  section.setAttribute('aria-label', heading);

  const h3 = document.createElement('h3');
  h3.className = 'browse-detail__links-heading text-subheadline';
  h3.textContent = heading;
  section.appendChild(h3);

  const ul = document.createElement('ul');
  ul.className = 'browse-detail__links-list';
  ul.setAttribute('role', 'list');

  for (const backlink of backlinks) {
    ul.appendChild(buildBacklinkItem(backlink, templates, onNavigate));
  }

  section.appendChild(ul);
  return section;
}

/** Update persisted relationships without replacing the active CodeMirror view. */
export function refreshNoteOutgoingLinks(
  el: NotesViewElements,
  templates: NotesTemplates,
  note: NoteDto,
  onNavigate: BrowseNavigateCallback,
): void {
  const scrollRegion = el.detailContent.querySelector('.cm-scroll-region');
  if (!scrollRegion) return;
  scrollRegion.querySelector('.note-detail__outgoing')?.remove();
  if (!note.links.length) return;
  const section = buildLinksSection('Links', note.links, templates, onNavigate, note.outgoing_links ?? []);
  section.classList.add('note-detail__outgoing');
  scrollRegion.append(section);
}

function buildLinkItem(
  link: LinkDto,
  templates: NotesTemplates,
  onNavigate: BrowseNavigateCallback,
  resolved?: OutgoingLinkDto,
): HTMLElement {
  const frag = templates.backlinkRow.content.cloneNode(true) as DocumentFragment;
  const row = frag.firstElementChild as HTMLElement;

  const btnEl = row.querySelector('.browse-link-row__btn') as HTMLElement | null;
  const labelEl = row.querySelector('.browse-link-row__label');
  const idEl = row.querySelector('.browse-link-row__id');

  if (btnEl) {
    btnEl.dataset.linkId = link.target;
    const kind = resolved?.target_kind.toLowerCase();
    const route = kind ? LINK_ROUTES[kind] : undefined;
    btnEl.dataset.linkKind = kind ?? 'unavailable';
    btnEl.setAttribute('aria-label', resolved ? `Open ${kind}: ${resolved.label}` : 'Linked item unavailable');
    if (route) btnEl.addEventListener('click', () => onNavigate(route, link.target));
    else {
      btnEl.setAttribute('aria-disabled', 'true');
      if (btnEl instanceof HTMLButtonElement) btnEl.disabled = true;
    }
  }

  if (labelEl) labelEl.textContent = resolved?.label || 'Linked item unavailable';
  if (idEl) idEl.textContent = resolved ? LINK_LABELS[resolved.target_kind.toLowerCase()] ?? 'Linked item' : link.target;

  return row;
}

function buildBacklinkItem(
  backlink: BacklinkDto,
  templates: NotesTemplates,
  onNavigate: BrowseNavigateCallback
): HTMLElement {
  const frag = templates.backlinkRow.content.cloneNode(true) as DocumentFragment;
  const row = frag.firstElementChild as HTMLElement;

  const btnEl = row.querySelector('.browse-link-row__btn') as HTMLElement | null;
  const labelEl = row.querySelector('.browse-link-row__label');
  const idEl = row.querySelector('.browse-link-row__id');

  const displayLabel = backlink.label || backlink.source_id;

  if (btnEl) {
    btnEl.dataset.linkId = backlink.source_id;
    btnEl.dataset.linkKind = backlink.source_kind;
    btnEl.setAttribute('aria-label', `${backlink.source_kind}: ${displayLabel}`);
    btnEl.addEventListener('click', () => {
      const kind = resolveKind(backlink.source_kind);
      onNavigate(kind, backlink.source_id);
    });
  }

  if (labelEl) labelEl.textContent = displayLabel;
  if (idEl) idEl.textContent = backlink.source_kind.toLowerCase() === 'note'
    ? 'Source note' : LINK_LABELS[backlink.source_kind.toLowerCase()] ?? 'Linked item';

  return row;
}

/**
 * resolveKind — maps a source_kind string to a valid BrowseNavigateCallback kind.
 */
function resolveKind(sourceKind: string): 'notes' | 'tasks' | 'events' {
  switch (sourceKind.toLowerCase()) {
    case 'task':
      return 'tasks';
    case 'event':
      return 'events';
    default:
      return 'notes';
  }
}
