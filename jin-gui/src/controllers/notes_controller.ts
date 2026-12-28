/**
 * NotesController — Stimulus controller for the Notes browse + detail view (GUI-S4).
 *
 * Wave 2A additions: 3-pane layout with folder rail.
 *   - loadFolders() populates the folder rail via listFolders() + renderFolderRail().
 *   - selectFolder(path) updates currentFolder and reloads the note list filtered by folder.
 *   - newFolder() prompts for a folder name and calls createFolder().
 *
 * Data flow (list):
 *   loadFolders() → FolderDto[] → renderFolderRail()
 *   listNotes({folder}) → NoteDto[] → sortNotesList() → renderNotesList()
 *
 * Data flow (detail):
 *   getNoteById(id) → NoteDto → renderNoteDetail()
 *
 * Navigation: clicking a note row opens the detail (local state).
 *            clicking a backlink/link dispatches jin:navigate (caught by RouterController).
 *
 * Connect pattern: data-controller="notes" on the notes <section> element.
 * Required <template> elements in the document:
 *   #tmpl-note-row       — note list row shell
 *   #tmpl-backlink-row   — link/backlink item shell (shared)
 *   #tmpl-folder-row     — folder rail row shell (Wave 2A)
 *
 * Targets:
 *   folderRail          — folder rail container (Wave 2A)
 *   folderList          — <ul> for folder rail rows (Wave 2A)
 *   listPanel           — wraps the list + empty/loading states
 *   list                — <ul> for note rows
 *   emptyState          — shown when list is empty
 *   loadingState        — shown while list invoke is in-flight
 *   detailPanel         — wraps the detail content area
 *   detailLoadingState  — shown while detail invoke is in-flight
 *   detailNotFoundState — shown when get_note returns not-found
 *   detailContent       — populated by renderNoteDetail()
 *
 * Actions:
 *   notes#showList         — back button in detail panel
 *   notes#openDetail       — jin:open-detail event handler (from RouterController)
 *   notes#newFolder        — "New Folder" button in folder rail
 */

import { Controller } from '@hotwired/stimulus';
import {
  listNotes,
  getNoteById,
  listFolders,
  createFolder,
  editNote,
  createNote,
  createTaskFromNote,
  searchNotes,
  listCollections,
  createCollection,
  renameCollection as renameCollectionInvoke,
  deleteCollection as deleteCollectionInvoke,
  evaluateCollection,
  updateCollectionQuery,
  listTags,
  importAttachment,
  importImageBytes,
  listNoteRevisions,
  previewNoteRevision,
  restoreNoteRevision,
  restoreDeletedNote,
  moveNote as moveNoteInvoke,
  renameFolder as renameFolderInvoke,
  deleteFolder as deleteFolderInvoke,
  deleteNote,
  archiveNote,
  restoreArchivedNote,
} from '../invoke';
import { openLinkedCreation } from '../lib/ui/linked_creation';
import { ConfirmDialog } from '../lib/ui/confirm_dialog';
import { isJinErrorDto, toSyntheticErrorDto } from '../types/error';
import type { CollectionDto, CollectionFilterDto, CollectionQueryDto } from '../types/dto';
import { renderFormError, clearFormError } from '../lib/capture/render';
import { filterNotesList, sortNotesList, formatNoteDate, noteDisplayTitle, deriveNoteExcerpt, type NotesFilter } from '../lib/notes/transform';
import {
  type NotesViewElements,
  type NotesTemplates,
  showListLoading,
  hideListLoading,
  renderNotesList,
  renderNoteDetail,
  refreshNoteOutgoingLinks,
  renderFolderTree,
  setTreeItemExpanded,
  focusTreeItem,
} from '../lib/notes/render';
import type { EditorHandle } from '../lib/notes/editor';
import { renderMarkdownFragment, hydrateManagedImages } from '../lib/notes/markdown';
import { applyNotesContentContract } from '../design-system/notes-content';
import { resolveImageAttachment } from '../invoke';
import { initIcons } from '../lib/icons';
import {
  buildFolderTree,
  flattenVisible,
  resolveTreeKey,
  type TreeNode,
} from '../lib/notes/folderTree';
import {
  loadFolderTreePrefs,
  saveFolderTreePrefs,
} from '../lib/notes/folderTreePrefs';
import { loadNotesExplorerView, saveNotesExplorerView, NOTES_EXPLORER_VIEW_CHANGED, type NotesExplorerView } from '../lib/notes/explorerPrefs';
import { openTagManager } from '../lib/ui/tag_manager';
import { JinModal } from '../lib/ui/modal';
import type { NoteContextAction } from '../lib/notes/contextMenu';

export default class NotesController extends Controller {
  // ── Targets ───────────────────────────────────────────────────────────────
  static targets = [
    'folderRail',
    'folderList',
    'listPanel',
    'list',
    'emptyState',
    'loadingState',
    'detailPanel',
    'detailLoadingState',
    'detailNotFoundState',
    'detailContent',
    // item 1 + 3: header action cluster + path breadcrumb
    'detailActions',
    'detailBreadcrumb',
    'newFolderModal',
    'newFolderInput',
    'newFolderError',
    // folder-mgmt dialogs (S3/S5)
    'renameFolderModal',
    'renameFolderInput',
    'renameFolderError',
    'deleteFolderModal',
    'deleteFolderMessage',
    // Search + declarative collections
    'searchInput',
    'resultCount',
    'explorerBody',
    'listViewButton',
    'cardsViewButton',
    'scopeTitle',
    'scopeDescription',
    'collectionList',
    'allNotesButton',
    'archiveNotesButton',
    'deletedNotesButton',
    'collectionModal',
    'collectionNameInput',
    'collectionFilterInput',
    'collectionFilterValueInput',
    'collectionSortInput',
    'collectionDirectionInput',
    'collectionError',
    'collectionTagSuggestions',
    'collectionRuleSummary',
    'renameCollectionModal',
    'renameCollectionInput',
    'renameCollectionError',
    'deleteCollectionModal',
    'deleteCollectionMessage',
    // History / restore
    'historyModal',
    'historyStatus',
    'historyRevisionList',
    'historyRevisionSelect',
    'historyPreview',
    'restoreRevisionButton',
    'restoreRevisionConfirmModal',
    'restoreRevisionMessage',
    // Persistent local conflict presentation
    'conflictPanel',
    'conflictMessage',
    'conflictStatus',
    'conflictReloadModal',
  ];

  declare folderRailTarget: HTMLElement;
  declare folderListTarget: HTMLElement;
  declare listPanelTarget: HTMLElement;
  declare listTarget: HTMLElement;
  declare emptyStateTarget: HTMLElement;
  declare loadingStateTarget: HTMLElement;
  declare detailPanelTarget: HTMLElement;
  declare detailLoadingStateTarget: HTMLElement;
  declare detailNotFoundStateTarget: HTMLElement;
  declare detailContentTarget: HTMLElement;
  /** Header container for icon-only attach/link action buttons (item 1). */
  declare detailActionsTarget: HTMLElement;
  /** Breadcrumb span showing the current folder path in the detail header (item 3). */
  declare detailBreadcrumbTarget: HTMLElement;
  declare newFolderModalTarget: HTMLDialogElement;
  declare newFolderInputTarget: HTMLInputElement;
  declare newFolderErrorTarget: HTMLElement;
  // folder-mgmt dialog targets (S5)
  declare renameFolderModalTarget: HTMLDialogElement;
  declare renameFolderInputTarget: HTMLInputElement;
  declare renameFolderErrorTarget: HTMLElement;
  declare deleteFolderModalTarget: HTMLDialogElement;
  declare deleteFolderMessageTarget: HTMLElement;
  declare searchInputTarget: HTMLInputElement;
  declare resultCountTarget: HTMLElement;
  declare explorerBodyTarget: HTMLElement;
  declare listViewButtonTarget: HTMLButtonElement;
  declare cardsViewButtonTarget: HTMLButtonElement;
  declare scopeTitleTarget: HTMLHeadingElement;
  declare scopeDescriptionTarget: HTMLElement;
  declare collectionListTarget: HTMLElement;
  declare allNotesButtonTarget: HTMLButtonElement;
  declare archiveNotesButtonTarget: HTMLButtonElement;
  declare deletedNotesButtonTarget: HTMLButtonElement;
  declare collectionModalTarget: HTMLDialogElement;
  declare collectionNameInputTarget: HTMLInputElement;
  declare collectionFilterInputTarget: HTMLSelectElement;
  declare collectionFilterValueInputTarget: HTMLInputElement;
  declare collectionSortInputTarget: HTMLSelectElement;
  declare collectionDirectionInputTarget: HTMLSelectElement;
  declare collectionErrorTarget: HTMLElement;
  declare collectionTagSuggestionsTarget: HTMLDataListElement;
  declare collectionRuleSummaryTarget: HTMLElement;
  declare renameCollectionModalTarget: HTMLDialogElement;
  declare renameCollectionInputTarget: HTMLInputElement;
  declare renameCollectionErrorTarget: HTMLElement;
  declare deleteCollectionModalTarget: HTMLDialogElement;
  declare deleteCollectionMessageTarget: HTMLElement;
  declare historyModalTarget: HTMLDialogElement;
  declare historyStatusTarget: HTMLElement;
  declare historyRevisionListTarget: HTMLElement;
  declare historyRevisionSelectTarget: HTMLSelectElement;
  declare historyPreviewTarget: HTMLElement;
  declare restoreRevisionButtonTarget: HTMLButtonElement;
  declare restoreRevisionConfirmModalTarget: HTMLDialogElement;
  declare restoreRevisionMessageTarget: HTMLElement;
  declare conflictPanelTarget: HTMLElement;
  declare conflictMessageTarget: HTMLElement;
  declare conflictStatusTarget: HTMLElement;
  declare conflictReloadModalTarget: HTMLDialogElement;

  // ── State ─────────────────────────────────────────────────────────────────

  /** Currently selected folder path. `undefined` = show all (no filter). */
  private currentFolder: string | undefined = undefined;
  /** Active saved collection. Folders and collections are mutually exclusive scopes. */
  private currentCollectionId: string | null = null;
  private showingArchive = false;
  private showingDeleted = false;
  private collections: CollectionDto[] = [];
  private noteTagNames: Record<string, string> = {};
  private noteTagColors: Record<string, string> = {};
  private noteContextTags: Array<{ slug: string; name: string; color?: string }> = [];
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private listRequestId = 0;
  private scopeSelectionId = 0;
  private explorerView: NotesExplorerView = 'list';
  private returnNoteId: string | null = null;
  private returnScrollTop = 0;
  private returnScopeKey = '';

  /** ID of the note currently shown in the detail panel. */
  private currentNoteId: string | null = null;

  /** The library stays available beside an open document on wide windows. */
  private libraryMedia: MediaQueryList | null = null;
  private libraryCollapsed = false;
  private libraryRootObserver: MutationObserver | null = null;
  private readonly onLibraryLayoutChanged = (): void => { this.updateLibraryLayout(); };

  /** Body of the note as last successfully saved (dirty-check baseline). */
  private lastSavedBody = '';

  /** Canonical revision used to reject stale concurrent editor saves. */
  private currentNoteRevision: number | undefined = undefined;

  /**
   * Handle for the currently mounted CM6 editor.
   * Flushed + destroyed before mounting a new note (caret-safe, §5 spec).
   * NEVER destroyed or re-mounted on the autosave path (§5 R1 guard).
   */
  private editorHandle: EditorHandle | null = null;
  private conflictActive = false;
  private conflictDraft = '';
  private selectedHistoryRevision: number | null = null;
  private historyRequestId = 0;
  /** Latest-wins guard for overlapping note-detail loads. */
  private detailRequestId = 0;
  private revokeHistoryMedia: (() => void) | null = null;
  private deleteNoteDialog: ConfirmDialog | null = null;
  private pendingDeleteNoteId: string | null = null;
  /** Latest list DTOs retain folder identity, which get_note intentionally omits. */
  private listedNotes = new Map<string, Parameters<typeof renderNotesList>[2][number]>();
  /** Serializes every body/title/tag revision for the mounted note. */
  private noteMutation: Promise<void> = Promise.resolve();
  private collectionRenameTarget: CollectionDto | null = null;
  private collectionDeleteTarget: CollectionDto | null = null;
  private collectionEditTarget: CollectionDto | null = null;
  private collectionSessionId = 0;
  private collectionSubmitting = false;
  private openCollectionMenu: HTMLElement | null = null;
  private collectionMenuTrigger: HTMLButtonElement | null = null;
  private onCollectionOutsidePointer = (event: PointerEvent): void => {
    if (this.openCollectionMenu && !this.openCollectionMenu.contains(event.target as Node) && !this.collectionMenuTrigger?.contains(event.target as Node)) this.closeCollectionMenu();
  };
  private onNoteAttachmentUpdated = (event: Event): void => {
    const noteId = (event as CustomEvent<{ noteId: string }>).detail?.noteId;
    if (!noteId || noteId !== this.currentNoteId) return;
    void this.loadDetail(noteId).then(() => {
      if (this.currentNoteId !== noteId) return;
      const status = document.createElement('span');
      status.className = 'notes-attach-feedback';
      status.setAttribute('role', 'status');
      status.textContent = 'Attached to event.';
      this.detailActionsTarget.append(status);
      this.detailActionsTarget.querySelector<HTMLButtonElement>('[data-note-id]')?.focus({ preventScroll: true });
      setTimeout(() => status.remove(), 4000);
    });
  };
  private onNoteContextAction = (event: Event): void => {
    const detail = (event as CustomEvent<{ action?: NoteContextAction; noteId?: string; value?: string }>).detail;
    if (!detail?.action || !detail.noteId) return;
    void this.runNoteContextAction(detail.action, detail.noteId, detail.value);
  };

  // ── Tree state (Wave 2B) ──────────────────────────────────────────────────

  /** Set of folder paths currently expanded in the tree. */
  private expandedFolders: Set<string> = new Set();

  /** Whether the folder-rail sidebar pane is collapsed. */
  private paneCollapsed = false;
  /** Stable user order for folder paths, persisted with tree expansion. */
  private folderOrder: string[] = [];

  /** Path of the currently focused treeitem (roving tabindex target). */
  private focusedFolderPath: string | null = null;
  /** A reorder replaces the tree DOM. Restore the moved folder's keyboard focus after it lands. */
  private pendingFolderFocus: string | null = null;

  /** Last tree built from loadFolders — used for keyboard nav (flattenVisible). */
  private cachedTree: TreeNode[] = [];

  // ── Folder management state (folder-mgmt / S5) ───────────────────────────

  /** Path being renamed (stored between renameFolder() open and submitRenameFolder()). */
  private renameTarget: string | null = null;

  /** Path being deleted (stored between deleteFolder() open and confirmDeleteFolder()). */
  private deleteTarget: string | null = null;

  /**
   * Parent prefix for the New Subfolder flow (D-NEW-SUBFOLDER-REUSE).
   * Set by newSubfolder(path); reset to undefined by newFolder().
   * submitNewFolder composes: parent ? `${parent}/${name}` : name.
   */
  private newFolderParent: string | undefined = undefined;

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  connect(): void {
    this.deleteNoteDialog = new ConfirmDialog({
      title: 'Delete Note',
      ariaLabel: 'Confirm note deletion',
      confirmLabel: 'Delete',
      variant: 'danger',
      icon: 'trash-2',
      onConfirm: () => this.confirmDeleteCurrentNote(),
      onClose: () => { this.pendingDeleteNoteId = null; },
    });
    // The approved medium workspace keeps the real note list beside an open
    // document.  At 760px it still has a useful reading measure and avoids a
    // disorienting list→detail replacement during tablet resize.
    this.libraryMedia = window.matchMedia?.('(min-width: 760px)') ?? null;
    this.libraryMedia?.addEventListener?.('change', this.onLibraryLayoutChanged);
    this.libraryRootObserver = new MutationObserver(this.onLibraryLayoutChanged);
    this.libraryRootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-text-scale'] });
    document.addEventListener('pointerdown', this.onCollectionOutsidePointer);
    window.addEventListener('jin:note-attachment-updated', this.onNoteAttachmentUpdated);
    window.addEventListener('notes-context-action', this.onNoteContextAction);
    // ── Restore tree prefs (D-PERSIST) ────────────────────────────────────
    const prefs = loadFolderTreePrefs();
    this.expandedFolders = new Set(prefs.expanded);
    this.folderOrder = prefs.order;
    // The shared navigation host now owns visibility. Legacy paneCollapsed is
    // deliberately ignored while folder expansion and selection remain intact.
    this.paneCollapsed = false;
    this.element.classList.remove('rail-collapsed');
    this.explorerView = loadNotesExplorerView();
    window.addEventListener(NOTES_EXPLORER_VIEW_CHANGED, this.onExplorerViewChanged);
    this.applyExplorerView();
    this.updateScopeTitle();

    void this.refreshTagMetadata(true);
    void this.loadFolders();
    void this.loadCollections();
    void this.loadList({});

    // Close new-folder dialog on backdrop click (clicking the <dialog> element itself,
    // outside the inner panel — mirrors the CaptureController pattern).
    this.newFolderModalTarget.addEventListener('click', (e: MouseEvent) => {
      if (e.target === this.newFolderModalTarget) this.closeNewFolder();
    });

    // Backdrop clicks for rename/delete dialogs (same pattern).
    this.renameFolderModalTarget.addEventListener('click', (e: MouseEvent) => {
      if (e.target === this.renameFolderModalTarget) this.closeRenameFolder();
    });
    this.deleteFolderModalTarget.addEventListener('click', (e: MouseEvent) => {
      if (e.target === this.deleteFolderModalTarget) this.closeDeleteFolder();
    });
    this.collectionModalTarget.addEventListener('click', (e: MouseEvent) => {
      if (e.target === this.collectionModalTarget) this.closeCollection();
    });
    this.collectionModalTarget.addEventListener('cancel', (event: Event) => {
      event.preventDefault();
      this.closeCollection();
    });
    this.renameCollectionModalTarget.addEventListener('click', (e: MouseEvent) => {
      if (e.target === this.renameCollectionModalTarget) this.closeRenameCollection();
    });
    this.deleteCollectionModalTarget.addEventListener('click', (e: MouseEvent) => {
      if (e.target === this.deleteCollectionModalTarget) this.closeDeleteCollection();
    });
    this.historyModalTarget.addEventListener('click', (e: MouseEvent) => {
      if (e.target === this.historyModalTarget) this.closeHistory();
    });
    this.historyModalTarget.addEventListener('cancel', (event: Event) => {
      event.preventDefault();
      this.closeHistory();
    });
  }

  disconnect(): void {
    this.deleteNoteDialog?.destroy();
    this.deleteNoteDialog = null;
    this.libraryMedia?.removeEventListener?.('change', this.onLibraryLayoutChanged);
    this.libraryMedia = null;
    this.libraryRootObserver?.disconnect();
    this.libraryRootObserver = null;
    this.listRequestId += 1;
    this.scopeSelectionId += 1;
    if (this.searchTimer !== null) clearTimeout(this.searchTimer);
    document.removeEventListener('pointerdown', this.onCollectionOutsidePointer);
    window.removeEventListener('jin:note-attachment-updated', this.onNoteAttachmentUpdated);
    window.removeEventListener('notes-context-action', this.onNoteContextAction);
    window.removeEventListener(NOTES_EXPLORER_VIEW_CHANGED, this.onExplorerViewChanged);
    this.closeCollectionMenu();
  }

  // ── Folder rail actions (Wave 2A) ──────────────────────────────────────────

  /**
   * loadFolders — invoke list_folders, build the tree, and render the folder rail.
   * Called on connect and after folder creation or selection.
   *
   * D-RERENDER: full re-render on data refresh only. Restores:
   *   - Focus by [data-folder-path] (roving tabindex rebuild).
   *   - Expanded visibility from the persistent expanded Set.
   */
  async loadFolders(): Promise<void> {
    try {
      const folders = await listFolders();
      this.cachedTree = buildFolderTree(folders, this.folderOrder);
      renderFolderTree(
        this.folderListTarget,
        this.viewTemplates,
        this.cachedTree,
        {
          activeFolder: this.currentFolder,
          expanded: this.expandedFolders,
          focusedPath: this.focusedFolderPath,
        },
        {
          onSelect: (path) => { void this.selectFolder(path); },
          onToggle: (path) => { this.toggleFolder(path); },
          // S4: drag-note-into-folder
          onDropNote: (folderPath, noteId) => { void this.handleDropNote(folderPath, noteId); },
          // S5: kebab menu actions
          onRename: (path) => { this.renameFolder(path); },
          onDelete: (path) => { this.deleteFolder(path); },
          onNewSubfolder: (path) => { this.newSubfolder(path); },
          onReorderFolder: (path, target, placement) => { this.reorderFolder(path, target, placement); },
          onMoveFolder: (path, direction) => { this.reorderFolderByKeyboard(path, direction === 'up' ? 'ArrowUp' : 'ArrowDown'); },
        }
      );
      initIcons();
      if (this.pendingFolderFocus) {
        const focusPath = this.pendingFolderFocus;
        this.pendingFolderFocus = null;
        queueMicrotask(() => focusTreeItem(this.folderListTarget, focusPath));
      }
      // Each row carries menu inventory captured at render time. Refresh the
      // existing list after folder discovery so Move to is immediately useful.
      if (this.listedNotes.size > 0) this.renderList([...this.listedNotes.values()]);
    } catch (err: unknown) {
      if (isJinErrorDto(err)) {
        this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
      } else {
        console.error('[NotesController] unexpected error loading folders:', err);
      }
    }
  }

  /**
   * selectFolder — update the active folder and reload the note list.
   * Called when a folder row button is clicked (from renderFolderRail callback).
   *
   * If a note editor is currently open, this method flushes any pending edits and
   * tears it down (mirror of the loadDetail §280-284 teardown) before restoring
   * the list view. Without this, loadList renders into the still-hidden listPanel
   * while detailPanel stays on screen — the click looks dead.
   */
  async selectFolder(path: string): Promise<void> {
    const selectionId = ++this.scopeSelectionId;
    if (!(await this.leaveDetailForScope(selectionId))) return;
    if (selectionId !== this.scopeSelectionId) return;

    this.clearExplorerSearch();
    this.currentFolder = path;
    this.currentCollectionId = null;
    this.showingArchive = false;
    this.showingDeleted = false;
    this.updateScopeTitle();
    this.collapsePaneForCompactNavigation();
    // Re-render rail to update active highlight
    void this.loadFolders();
    this.renderCollections();
    // Reload note list with folder filter (listPanel is now visible)
    void this.loadList({ folder: path });
  }

  /** Select the default all-notes scope without discarding a paused conflict draft. */
  async selectAllNotes(): Promise<void> {
    const selectionId = ++this.scopeSelectionId;
    if (!(await this.leaveDetailForScope(selectionId))) return;
    if (selectionId !== this.scopeSelectionId) return;
    this.clearExplorerSearch();
    this.currentFolder = undefined;
    this.currentCollectionId = null;
    this.showingArchive = false;
    this.showingDeleted = false;
    this.updateScopeTitle();
    this.collapsePaneForCompactNavigation();
    this.renderCollections();
    void this.loadFolders();
    void this.loadList({});
  }

  async selectArchiveNotes(): Promise<void> {
    const selectionId = ++this.scopeSelectionId;
    if (!(await this.leaveDetailForScope(selectionId))) return;
    if (selectionId !== this.scopeSelectionId) return;
    this.clearExplorerSearch();
    this.currentFolder = undefined;
    this.currentCollectionId = null;
    this.showingArchive = true;
    this.showingDeleted = false;
    this.updateScopeTitle();
    this.renderCollections();
    await this.loadActiveList();
  }

  async selectDeletedNotes(): Promise<void> {
    const selectionId = ++this.scopeSelectionId;
    if (!(await this.leaveDetailForScope(selectionId))) return;
    if (selectionId !== this.scopeSelectionId) return;
    this.clearExplorerSearch();
    this.currentFolder = undefined;
    this.currentCollectionId = null;
    this.showingArchive = false;
    this.showingDeleted = true;
    this.updateScopeTitle();
    this.renderCollections();
    await this.loadActiveList();
  }

  // ── Tree expand/collapse + keyboard + pane actions (Wave 2B) ────────────────

  /**
   * toggleFolder — flip a folder's expanded state and apply targeted DOM.
   * Called by the chevron click callback from renderFolderTree (D-RERENDER:
   * targeted-DOM only, no full re-render).
   */
  toggleFolder(path: string): void {
    if (this.expandedFolders.has(path)) {
      this.expandedFolders.delete(path);
      setTreeItemExpanded(this.folderListTarget, path, false);
    } else {
      this.expandedFolders.add(path);
      setTreeItemExpanded(this.folderListTarget, path, true);
    }
    this.saveTreePrefs();
  }

  /**
   * onTreeKeydown — delegated keydown handler on the tree container.
   * data-action="keydown->notes#onTreeKeydown" on <ul role="tree">.
   *
   * Calls resolveTreeKey (pure) then applies focus/expand/collapse/select
   * via targeted DOM (D-RERENDER).
   */
  onTreeKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement;
    const li = target.closest<HTMLElement>('[role="treeitem"]');
    if (!li) return;

    // Derive focused path from the treeitem's .folder-row__btn[data-folder-path].
    const btn = li.querySelector<HTMLElement>('.folder-row__btn');
    const path = btn?.dataset.folderPath ?? '';

    // Reordering has priority over the ordinary Arrow and End tree navigation.
    // This keeps the moved folder focused after the rail redraws.
    if (event.altKey && event.shiftKey && ['ArrowUp', 'ArrowDown', 'End'].includes(event.key)) {
      event.preventDefault();
      this.reorderFolderByKeyboard(path, event.key);
      return;
    }

    const visible = flattenVisible(this.cachedTree, this.expandedFolders);
    const visiblePaths = visible.map((n) => n.path);
    const isParentMap = new Map(visible.map((n) => [n.path, n.isParent]));

    const result = resolveTreeKey(event.key, {
      visiblePaths,
      focusedPath: path,
      expandedSet: this.expandedFolders,
      isParentMap,
    });

    // Prevent default scroll/browser behaviour for all recognized tree keys,
    // including no-op cases (e.g. ArrowDown at the last item) to stop page scroll.
    const isNavKey = [
      'ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End', 'Enter', ' ',
    ].includes(event.key);
    const handled = result.nextFocusPath !== undefined
      || result.expand !== undefined
      || result.collapse !== undefined
      || result.select === true
      || isNavKey;
    if (handled) event.preventDefault();

    if (result.expand) {
      this.expandedFolders.add(result.expand);
      setTreeItemExpanded(this.folderListTarget, result.expand, true);
      this.saveTreePrefs();
    }

    if (result.collapse) {
      this.expandedFolders.delete(result.collapse);
      setTreeItemExpanded(this.folderListTarget, result.collapse, false);
      this.saveTreePrefs();
    }

    if (result.nextFocusPath !== undefined) {
      this.focusedFolderPath = result.nextFocusPath;
      focusTreeItem(this.folderListTarget, result.nextFocusPath);
    } else if (isNavKey) {
      // No focus movement (e.g. ArrowDown at last item, ArrowRight expand, Enter).
      // Re-apply roving tabindex to the current node so tabindex=0 is always set
      // on the active treeitem after any recognized key (WAI-ARIA roving-tabindex).
      this.focusedFolderPath = path;
      focusTreeItem(this.folderListTarget, path);
    }

    if (result.select === true) {
      void this.selectFolder(path);
    }

  }

  // ── Private tree-pref helper ──────────────────────────────────────────────

  private saveTreePrefs(): void {
    saveFolderTreePrefs({
      expanded: [...this.expandedFolders],
      paneCollapsed: this.paneCollapsed,
      order: this.folderOrder,
    });
  }

  /** Find the sibling list that owns a folder path without flattening unrelated branches. */
  private folderSiblings(path: string): TreeNode[] {
    const find = (nodes: TreeNode[]): TreeNode[] => {
      if (nodes.some(node => node.path === path)) return nodes;
      for (const node of nodes) {
        const nested = find(node.children);
        if (nested.length) return nested;
      }
      return [];
    };
    return find(this.cachedTree).filter(node => node.path !== '');
  }

  /** Persist one sibling sequence in the shared preference order and redraw it. */
  private setSiblingOrder(paths: string[], siblingPaths: string[], focusPath: string): void {
    const known: string[] = [];
    const collect = (nodes: TreeNode[]): void => {
      for (const node of nodes) {
        if (node.path !== '') known.push(node.path);
        collect(node.children);
      }
    };
    collect(this.cachedTree);
    const existing = this.folderOrder.filter(folderPath => known.includes(folderPath));
    for (const folderPath of known) if (!existing.includes(folderPath)) existing.push(folderPath);
    const firstSiblingIndex = Math.min(...siblingPaths.map(path => {
      const index = existing.indexOf(path);
      return index < 0 ? Number.MAX_SAFE_INTEGER : index;
    }));
    const withoutSiblings = existing.filter(folderPath => !siblingPaths.includes(folderPath));
    withoutSiblings.splice(Number.isFinite(firstSiblingIndex) ? firstSiblingIndex : withoutSiblings.length, 0, ...paths);
    this.folderOrder = withoutSiblings;
    this.focusedFolderPath = focusPath;
    this.pendingFolderFocus = focusPath;
    this.saveTreePrefs();
    void this.loadFolders();
  }

  /** Persist a drop before or after a sibling. Cross-branch drops are ignored. */
  private reorderFolder(path: string, target: string, placement: 'before' | 'after'): void {
    const siblings = this.folderSiblings(path);
    if (!siblings.some(node => node.path === target)) return;
    const ordered = siblings.map(node => node.path).filter(folderPath => folderPath !== path);
    const targetIndex = ordered.indexOf(target);
    ordered.splice(targetIndex + (placement === 'after' ? 1 : 0), 0, path);
    this.setSiblingOrder(ordered, siblings.map(node => node.path), path);
  }

  private reorderFolderByKeyboard(path: string, key: string): void {
    if (!path) return;
    const siblings = this.folderSiblings(path);
    const index = siblings.findIndex(node => node.path === path);
    if (index < 0) return;
    if (key === 'End') {
      const order = siblings.map(node => node.path).filter(folderPath => folderPath !== path);
      order.push(path);
      this.setSiblingOrder(order, siblings.map(node => node.path), path);
      return;
    }
    const target = siblings[key === 'ArrowUp' ? index - 1 : index + 1];
    if (!target) return;
    if (key === 'ArrowUp') this.reorderFolder(path, target.path, 'before');
    else {
      const afterTarget = siblings[index + 2];
      if (afterTarget) this.reorderFolder(path, afterTarget.path, 'before');
      else {
        const order = siblings.map(node => node.path).filter(folderPath => folderPath !== path);
        order.push(path);
        this.setSiblingOrder(order, siblings.map(node => node.path), path);
      }
    }
  }

  /**
   * newFolder — open the New Folder dialog (top-level folder; resets newFolderParent).
   * data-action="click->notes#newFolder" on the New Folder button.
   * Replaces the old window.prompt() approach (which is a silent no-op in Tauri webviews).
   */
  newFolder(): void {
    this.newFolderParent = undefined; // not a subfolder
    this.newFolderInputTarget.value = '';
    clearFormError(this.newFolderErrorTarget);
    this.newFolderModalTarget.showModal();
    this.newFolderInputTarget.focus();
  }

  /**
   * submitNewFolder — handle the New Folder form submit.
   * data-action="submit->notes#submitNewFolder" on the <form> inside the dialog.
   *
   * D-NEW-SUBFOLDER-REUSE: if newFolderParent is set (via newSubfolder(path)),
   * the path is composed as `${parent}/${name}`; otherwise just `name`.
   */
  async submitNewFolder(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newFolderInputTarget.value.trim();
    if (!name) {
      renderFormError(this.newFolderErrorTarget, 'Folder name is required.');
      return;
    }
    // D-NEW-SUBFOLDER-REUSE: compose parent + "/" + name if parent is set.
    const path = this.newFolderParent ? `${this.newFolderParent}/${name}` : name;
    clearFormError(this.newFolderErrorTarget);
    try {
      await createFolder(path);
      this.newFolderModalTarget.close();
      this.newFolderParent = undefined;
      this.currentFolder = path;
      await this.loadFolders();
      initIcons();
    } catch (err: unknown) {
      if (isJinErrorDto(err)) {
        // e.g. code 2 = invalid path (backslash, absolute, "..", ".", empty)
        // Surface inline — do NOT close the dialog.
        renderFormError(this.newFolderErrorTarget, err.message);
      } else {
        renderFormError(
          this.newFolderErrorTarget,
          'An unexpected error occurred. Please try again.'
        );
      }
    }
  }

  /**
   * closeNewFolder — cancel the dialog (Cancel button or backdrop click).
   * data-action="click->notes#closeNewFolder" on the Cancel and close buttons.
   */
  closeNewFolder(): void {
    this.newFolderParent = undefined;
    this.newFolderModalTarget.close();
  }

  // ── Folder management actions (folder-mgmt / S3+S5) ───────────────────────

  /**
   * S4: handleDropNote — called when a note is dropped on a folder row.
   *
   * Same-folder guard: reads `data-note-folder` from the dragged note's DOM element
   * (set in buildNoteRow) to avoid a redundant move when the note is already in the
   * target folder (D-DRAG-DATA).
   */
  async handleDropNote(folderPath: string, noteId: string): Promise<void> {
    // Look up the note's current folder from the DOM (set as data-note-folder in buildNoteRow)
    const noteEl = document.querySelector<HTMLElement>(
      `.browse-row__inner[data-note-id="${noteId}"]`
    );
    const noteCurrentFolder = noteEl?.dataset.noteFolder ?? '';
    if (folderPath === noteCurrentFolder) return; // already here — no-op

    try {
      await moveNoteInvoke(noteId, folderPath);
      await this.loadFolders();
      await this.loadList({ folder: this.currentFolder });
    } catch (err: unknown) {
      if (isJinErrorDto(err)) {
        this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
      } else {
        console.error('[NotesController] unexpected error moving note via drag:', err);
      }
    }
  }

  /**
   * S5: renameFolder — open the Rename Folder dialog, prefilled with the leaf name.
   * Called from the tree's kebab Rename menuitem via cb.onRename.
   */
  renameFolder(path: string): void {
    this.renameTarget = path;
    const leafName = path.split('/').pop() ?? path;
    this.renameFolderInputTarget.value = leafName;
    clearFormError(this.renameFolderErrorTarget);
    this.renameFolderModalTarget.showModal();
    this.renameFolderInputTarget.focus();
  }

  /**
   * submitRenameFolder — form submit handler for the rename dialog.
   * Computes newPath = parent prefix + new name, calls renameFolderInvoke,
   * applies D-CURRENT-FOLDER-SYNC, reloads tree + list.
   * data-action="submit->notes#submitRenameFolder"
   */
  async submitRenameFolder(event: Event): Promise<void> {
    event.preventDefault();
    if (!this.renameTarget) return;

    const name = this.renameFolderInputTarget.value.trim();
    if (!name) {
      renderFormError(this.renameFolderErrorTarget, 'Folder name is required.');
      return;
    }

    const oldPath = this.renameTarget;
    // Compute new path: preserve the parent prefix.
    const lastSlash = oldPath.lastIndexOf('/');
    const parentPrefix = lastSlash >= 0 ? oldPath.slice(0, lastSlash + 1) : '';
    const newPath = parentPrefix + name;

    clearFormError(this.renameFolderErrorTarget);
    try {
      await renameFolderInvoke(oldPath, newPath);
      this.renameFolderModalTarget.close();
      this.renameTarget = null;
      // D-CURRENT-FOLDER-SYNC: remap currentFolder / expandedFolders / focusedFolderPath
      this.remapAfterRename(oldPath, newPath);
      this.updateScopeTitle();
      await this.loadFolders();
      void this.loadList({ folder: this.currentFolder });
    } catch (err: unknown) {
      if (isJinErrorDto(err)) {
        renderFormError(this.renameFolderErrorTarget, err.message);
      } else {
        renderFormError(
          this.renameFolderErrorTarget,
          'An unexpected error occurred. Please try again.'
        );
      }
    }
  }

  /**
   * closeRenameFolder — cancel the rename dialog.
   * data-action="click->notes#closeRenameFolder"
   */
  closeRenameFolder(): void {
    this.renameTarget = null;
    this.renameFolderModalTarget.close();
  }

  /**
   * S5: deleteFolder — open the Delete Folder confirm dialog.
   * Shows "Move N notes to <parent> and delete?" message from cachedTree.
   * Called from the tree's kebab Delete menuitem via cb.onDelete.
   */
  deleteFolder(path: string): void {
    this.deleteTarget = path;
    const count = this.subtreeNoteCount(path);
    const lastSlash = path.lastIndexOf('/');
    const parentLabel = lastSlash >= 0 ? path.slice(0, lastSlash) || 'Notes' : 'Notes';
    const leafName = path.split('/').pop() ?? path;
    const noun = count === 1 ? 'note' : 'notes';
    this.deleteFolderMessageTarget.textContent =
      `Move ${count} ${noun} to "${parentLabel}" and delete "${leafName}"?`;
    this.deleteFolderModalTarget.showModal();
  }

  /**
   * confirmDeleteFolder — confirm handler for the delete dialog.
   * Calls deleteFolderInvoke, applies D-CURRENT-FOLDER-SYNC, reloads tree + list.
   * data-action="click->notes#confirmDeleteFolder"
   */
  async confirmDeleteFolder(): Promise<void> {
    if (!this.deleteTarget) return;
    const path = this.deleteTarget;
    try {
      await deleteFolderInvoke(path);
      this.deleteFolderModalTarget.close();
      this.deleteTarget = null;
      // D-CURRENT-FOLDER-SYNC: remap after delete
      this.remapAfterDelete(path);
      this.updateScopeTitle();
      await this.loadFolders();
      void this.loadList({ folder: this.currentFolder });
    } catch (err: unknown) {
      if (isJinErrorDto(err)) {
        this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
      } else {
        console.error('[NotesController] unexpected error deleting folder:', err);
      }
    }
  }

  /**
   * closeDeleteFolder — cancel the delete dialog.
   * data-action="click->notes#closeDeleteFolder"
   */
  closeDeleteFolder(): void {
    this.deleteTarget = null;
    this.deleteFolderModalTarget.close();
  }

  /**
   * newSubfolder — open the New Folder dialog with this path as the parent prefix.
   * Reuses the existing New Folder dialog (D-NEW-SUBFOLDER-REUSE).
   * Called from the tree's kebab New Subfolder menuitem via cb.onNewSubfolder.
   */
  newSubfolder(parentPath: string): void {
    this.newFolderParent = parentPath;
    this.newFolderInputTarget.value = '';
    clearFormError(this.newFolderErrorTarget);
    this.newFolderModalTarget.showModal();
    this.newFolderInputTarget.focus();
  }

  // ── D-CURRENT-FOLDER-SYNC helpers ─────────────────────────────────────────

  /**
   * remapAfterRename — remap currentFolder / expandedFolders / focusedFolderPath
   * after renaming oldPath→newPath (D-CURRENT-FOLDER-SYNC).
   */
  private remapAfterRename(oldPath: string, newPath: string): void {
    const prefix = oldPath + '/';

    // Remap currentFolder
    if (this.currentFolder === oldPath) {
      this.currentFolder = newPath;
    } else if (this.currentFolder?.startsWith(prefix)) {
      this.currentFolder = newPath + this.currentFolder.slice(oldPath.length);
    }

    // Remap expandedFolders
    const newExpanded = new Set<string>();
    for (const f of this.expandedFolders) {
      if (f === oldPath) {
        newExpanded.add(newPath);
      } else if (f.startsWith(prefix)) {
        newExpanded.add(newPath + f.slice(oldPath.length));
      } else {
        newExpanded.add(f);
      }
    }
    this.expandedFolders = newExpanded;

    // Remap focusedFolderPath
    if (this.focusedFolderPath === oldPath) {
      this.focusedFolderPath = newPath;
    } else if (this.focusedFolderPath?.startsWith(prefix)) {
      this.focusedFolderPath = newPath + this.focusedFolderPath.slice(oldPath.length);
    }

    this.folderOrder = this.folderOrder.map(folderPath => folderPath === oldPath
      ? newPath
      : folderPath.startsWith(prefix) ? newPath + folderPath.slice(oldPath.length) : folderPath);

    this.saveTreePrefs();
    this.updateScopeTitle();
  }

  /**
   * remapAfterDelete — reset currentFolder / expandedFolders / focusedFolderPath
   * after deleting path (D-CURRENT-FOLDER-SYNC).
   */
  private remapAfterDelete(path: string): void {
    const prefix = path + '/';
    const lastSlash = path.lastIndexOf('/');
    const parent = lastSlash >= 0 ? path.slice(0, lastSlash) : '';

    // Reset currentFolder to parent if it was inside the deleted subtree
    if (this.currentFolder === path || this.currentFolder?.startsWith(prefix)) {
      this.currentFolder = parent;
    }

    // Drop deleted path and all descendants from expandedFolders
    const newExpanded = new Set<string>();
    for (const f of this.expandedFolders) {
      if (f !== path && !f.startsWith(prefix)) {
        newExpanded.add(f);
      }
    }
    this.expandedFolders = newExpanded;

    // Reset focusedFolderPath
    if (this.focusedFolderPath === path || this.focusedFolderPath?.startsWith(prefix)) {
      this.focusedFolderPath = parent;
    }

    this.folderOrder = this.folderOrder.filter(folderPath => folderPath !== path && !folderPath.startsWith(prefix));

    this.saveTreePrefs();
    this.updateScopeTitle();
  }

  /**
   * subtreeNoteCount — sum note_count for all nodes whose path is inside the subtree
   * rooted at targetPath (inclusive). Used by deleteFolder to show the move count.
   */
  private subtreeNoteCount(targetPath: string): number {
    const prefix = targetPath + '/';
    let count = 0;
    const walk = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        if (node.path === targetPath || node.path.startsWith(prefix)) {
          count += node.note_count;
        }
        if (node.children.length > 0) {
          walk(node.children);
        }
      }
    };
    walk(this.cachedTree);
    return count;
  }

  // ── Declarative Collections ────────────────────────────────────────────────

  private async loadCollections(): Promise<void> {
    try {
      this.collections = await listCollections();
      this.renderCollections();
      this.updateScopeTitle();
      initIcons();
    } catch (err: unknown) {
      if (isJinErrorDto(err)) {
        this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
      } else {
        console.error('[NotesController] unexpected error loading collections:', err);
      }
    }
  }

  /**
   * Render saved collection rows using DOM APIs only. The rail intentionally
   * exposes filters through the dialog controls, never a raw query language.
   */
  private renderCollections(): void {
    this.closeCollectionMenu();
    this.collectionListTarget.replaceChildren();
    const allNotesActive = !this.showingArchive && !this.showingDeleted && this.currentCollectionId === null && this.currentFolder === undefined;
    this.allNotesButtonTarget.classList.toggle('is-active', allNotesActive);
    if (allNotesActive) {
      this.allNotesButtonTarget.setAttribute('aria-current', 'page');
    } else {
      this.allNotesButtonTarget.removeAttribute('aria-current');
    }
    this.archiveNotesButtonTarget.classList.toggle('is-active', this.showingArchive);
    this.archiveNotesButtonTarget.toggleAttribute('aria-current', this.showingArchive);
    this.deletedNotesButtonTarget.classList.toggle('is-active', this.showingDeleted);
    this.deletedNotesButtonTarget.toggleAttribute('aria-current', this.showingDeleted);

    for (const collection of this.collections) {
      const item = document.createElement('li');
      item.className = 'notes-collection-item';

      const select = document.createElement('button');
      select.type = 'button';
      select.className = 'notes-collection-row jin-navigation-row';
      select.classList.toggle('is-active', collection.id === this.currentCollectionId);
      const label = document.createElement('span');
      label.className = 'jin-navigation-row__label';
      label.textContent = collection.name;
      select.appendChild(label);
      if (collection.id === this.currentCollectionId) {
        select.setAttribute('aria-current', 'page');
      } else {
        select.removeAttribute('aria-current');
      }
      select.addEventListener('click', () => { void this.selectCollection(collection.id); });

      const actions = document.createElement('div');
      actions.className = 'notes-collection-actions jin-navigation-row__actions';
      const menuButton = document.createElement('button');
      menuButton.type = 'button';
      menuButton.className = 'notes-collection-action jin-control jin-control--icon';
      menuButton.setAttribute('aria-label', `More options for ${collection.name}`);
      menuButton.setAttribute('aria-haspopup', 'menu');
      menuButton.setAttribute('aria-expanded', 'false');
      const glyph = document.createElement('i');
      glyph.setAttribute('data-lucide', 'ellipsis-vertical');
      glyph.setAttribute('aria-hidden', 'true');
      menuButton.append(glyph);
      const menu = document.createElement('div');
      menu.className = 'notes-collection-menu';
      menu.setAttribute('role', 'menu');
      menu.setAttribute('aria-label', `${collection.name} actions`);
      menu.hidden = true;
      const menuAction = (label: string, run: () => void): HTMLButtonElement => {
        const button = document.createElement('button');
        button.type = 'button';
        button.role = 'menuitem';
        button.textContent = label;
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          this.closeCollectionMenu();
          run();
        });
        menu.append(button);
        return button;
      };
      menuAction('Edit rules', () => this.editCollection(collection.id));
      menuAction('Rename', () => this.renameCollection(collection.id));
      menuAction('Delete collection', () => this.deleteCollection(collection.id));
      menuButton.addEventListener('click', (event) => {
        event.stopPropagation();
        if (this.openCollectionMenu === menu) { this.closeCollectionMenu(true); return; }
        this.closeCollectionMenu();
        document.body.append(menu);
        menu.hidden = false;
        const viewportWidth = Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth);
        const anchor = menuButton.getBoundingClientRect();
        const bounds = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(8, Math.min(viewportWidth - bounds.width - 8, anchor.right - bounds.width))}px`;
        menu.style.top = `${anchor.bottom + bounds.height + 8 <= window.innerHeight
          ? anchor.bottom + 4
          : Math.max(8, anchor.top - bounds.height - 4)}px`;
        menuButton.setAttribute('aria-expanded', 'true');
        this.openCollectionMenu = menu;
        this.collectionMenuTrigger = menuButton;
        menu.querySelector<HTMLButtonElement>('button')?.focus();
      });
      menu.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          this.closeCollectionMenu(true);
          return;
        }
        const buttons = Array.from(menu.querySelectorAll<HTMLButtonElement>('button'));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          buttons[(index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
        }
      });
      actions.append(menuButton, menu);
      item.append(select, actions);
      this.collectionListTarget.appendChild(item);
    }
  }

  private closeCollectionMenu(restoreFocus = false): void {
    if (this.openCollectionMenu) {
      this.openCollectionMenu.hidden = true;
      this.openCollectionMenu.remove();
    }
    this.collectionMenuTrigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) this.collectionMenuTrigger?.focus({ preventScroll: true });
    this.openCollectionMenu = null;
    this.collectionMenuTrigger = null;
  }

  async selectCollection(id: string): Promise<void> {
    const selectionId = ++this.scopeSelectionId;
    if (!(await this.leaveDetailForScope(selectionId))) return;
    if (selectionId !== this.scopeSelectionId) return;
    this.clearExplorerSearch();
    this.currentCollectionId = id;
    this.currentFolder = undefined;
    this.showingArchive = false;
    this.showingDeleted = false;
    this.updateScopeTitle();
    this.collapsePaneForCompactNavigation();
    this.renderCollections();
    void this.loadFolders();
    await this.loadActiveList();
  }

  newCollection(): void {
    this.collectionSessionId += 1;
    this.collectionSubmitting = false;
    this.collectionEditTarget = null;
    for (const control of [this.collectionNameInputTarget, this.collectionFilterInputTarget, this.collectionFilterValueInputTarget, this.collectionSortInputTarget, this.collectionDirectionInputTarget]) control.disabled = false;
    this.collectionModalTarget.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled = false;
    this.collectionModalTarget.setAttribute('aria-label', 'Create collection');
    this.collectionModalTarget.querySelector('.action-dialog__title')!.textContent = 'New Collection';
    this.collectionModalTarget.querySelector<HTMLButtonElement>('button[type="submit"]')!.textContent = 'Create';
    this.collectionNameInputTarget.value = '';
    this.collectionFilterInputTarget.value = 'all';
    this.collectionFilterValueInputTarget.value = '';
    this.collectionSortInputTarget.value = 'updated';
    this.collectionDirectionInputTarget.value = 'desc';
    this.collectionRuleSummaryTarget.textContent = 'All notes';
    this.onCollectionFilterChange();
    clearFormError(this.collectionErrorTarget);
    this.collectionModalTarget.showModal();
    void this.populateCollectionTags();
    this.collectionNameInputTarget.focus();
  }

  private static simpleCollectionFilter(filter: CollectionFilterDto): filter is Extract<CollectionFilterDto, { op: 'all' | 'tag' | 'status' | 'body_contains' }> {
    return filter.op === 'tag' || filter.op === 'status' || filter.op === 'body_contains' || (filter.op === 'all' && filter.clauses.length === 0);
  }

  private collectionRuleDescription(filter: CollectionFilterDto): string {
    switch (filter.op) {
      case 'all': return filter.clauses.length ? 'Advanced saved rules' : 'All notes';
      case 'tag': return `Tagged ${filter.value}`;
      case 'status': return `${filter.value === 'archived' ? 'Archived' : 'Active'} notes`;
      case 'body_contains': return `Contains “${filter.value}”`;
      default: return 'Advanced saved rules';
    }
  }

  editCollection(id: string): void {
    const target = this.collections.find(candidate => candidate.id === id);
    if (!target) return;
    this.collectionSessionId += 1;
    this.collectionSubmitting = false;
    this.collectionEditTarget = target;
    this.collectionModalTarget.setAttribute('aria-label', `Edit ${target.name} collection rules`);
    this.collectionModalTarget.querySelector('.action-dialog__title')!.textContent = 'Edit Collection';
    const submit = this.collectionModalTarget.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    submit.textContent = 'Save changes';
    this.collectionNameInputTarget.value = target.name;
    const filter = target.query.filter;
    const simple = NotesController.simpleCollectionFilter(filter)
      && target.query.version === 1
      && target.query.sort.length === 1
      && ['created', 'updated', 'title'].includes(target.query.sort[0].field)
      && (target.query.limit === null || target.query.limit === undefined);
    this.collectionFilterInputTarget.value = simple ? filter.op : 'all';
    this.collectionFilterValueInputTarget.value = simple && filter.op !== 'all' ? filter.value : '';
    this.collectionSortInputTarget.value = simple ? target.query.sort[0].field : 'updated';
    this.collectionDirectionInputTarget.value = simple ? target.query.sort[0].direction : 'desc';
    this.collectionRuleSummaryTarget.textContent = simple
      ? this.collectionRuleDescription(filter)
      : 'This collection uses advanced rules. They can’t be changed in this editor; Rename and Delete remain available.';
    for (const control of [this.collectionNameInputTarget, this.collectionFilterInputTarget, this.collectionFilterValueInputTarget, this.collectionSortInputTarget, this.collectionDirectionInputTarget]) control.disabled = !simple;
    submit.disabled = !simple;
    clearFormError(this.collectionErrorTarget);
    this.collectionModalTarget.showModal();
    void this.populateCollectionTags();
    (simple ? this.collectionNameInputTarget : this.collectionModalTarget.querySelector<HTMLButtonElement>('.modal-close-btn')!)?.focus();
    this.onCollectionFilterChange();
  }

  onCollectionFilterChange(): void {
    const kind = this.collectionFilterInputTarget.value;
    const group = this.collectionFilterValueInputTarget.closest<HTMLElement>('.form-group');
    if (group) group.hidden = kind === 'all' || this.collectionFilterInputTarget.disabled;
    if (kind === 'status') {
      this.collectionFilterValueInputTarget.setAttribute('list', 'collection-tag-suggestions');
      this.collectionTagSuggestionsTarget.replaceChildren(new Option('Active', 'active'), new Option('Archived', 'archived'));
      this.collectionFilterValueInputTarget.placeholder = 'active or archived';
    } else {
      if (kind === 'tag') {
        this.collectionFilterValueInputTarget.setAttribute('list', 'collection-tag-suggestions');
        void this.populateCollectionTags();
      }
      else this.collectionFilterValueInputTarget.removeAttribute('list');
      this.collectionFilterValueInputTarget.placeholder = kind === 'tag' ? 'Tag name' : 'Text in note';
    }
    if (!this.collectionEditTarget) this.collectionRuleSummaryTarget.textContent = kind === 'all' ? 'All notes' : 'This view updates as matching notes change.';
  }

  private async populateCollectionTags(): Promise<void> {
    try {
      const tags = await listTags();
      if (!this.collectionModalTarget.open || this.collectionFilterInputTarget.value !== 'tag') return;
      this.collectionTagSuggestionsTarget.replaceChildren(...tags.map(tag => new Option(tag.slug, tag.slug)));
    } catch { this.collectionTagSuggestionsTarget.replaceChildren(); }
  }

  async submitCollection(event: Event): Promise<void> {
    event.preventDefault();
    if (this.collectionSubmitting) return;
    if (this.collectionEditTarget && this.collectionFilterInputTarget.disabled) return;
    const sessionId = this.collectionSessionId;
    const editTarget = this.collectionEditTarget;
    const name = this.collectionNameInputTarget.value.trim();
    const filterKind = this.collectionFilterInputTarget.value;
    const filterValue = this.collectionFilterValueInputTarget.value.trim();
    if (!name) {
      renderFormError(this.collectionErrorTarget, 'Collection name is required.');
      return;
    }
    if (filterKind !== 'all' && !filterValue) {
      renderFormError(this.collectionErrorTarget, 'Enter a value for this filter.');
      return;
    }
    if (filterKind === 'status' && !['active', 'archived'].includes(filterValue)) {
      renderFormError(this.collectionErrorTarget, 'Choose active or archived status.');
      return;
    }

    const filter: CollectionFilterDto = filterKind === 'all'
      ? { op: 'all', clauses: [] }
      : filterKind === 'tag'
        ? { op: 'tag', value: filterValue }
        : filterKind === 'status'
          ? { op: 'status', value: filterValue }
          : { op: 'body_contains', value: filterValue };
    const query: CollectionQueryDto = {
      ...(this.collectionEditTarget?.query ?? {}),
      version: 1,
      filter,
      sort: [{
        field: this.collectionSortInputTarget.value as 'created' | 'updated' | 'title',
        direction: this.collectionDirectionInputTarget.value as 'asc' | 'desc',
      }],
      limit: null,
    };

    try {
      this.collectionSubmitting = true;
      this.collectionModalTarget.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled = true;
      if (editTarget) {
        const target = editTarget;
        await updateCollectionQuery(target.id, query);
        if (name !== target.name) await renameCollectionInvoke(target.id, name);
        await this.loadCollections();
        if (sessionId !== this.collectionSessionId) return;
        this.collectionEditTarget = null;
        this.collectionModalTarget.close();
        if (this.currentCollectionId === target.id) await this.loadActiveList();
        return;
      }
      const created = await createCollection({ name, query });
      await this.loadCollections();
      if (sessionId !== this.collectionSessionId) return;
      this.collectionModalTarget.close();
      this.updateScopeTitle();
      await this.selectCollection(created.id);
    } catch (err: unknown) {
      if (sessionId !== this.collectionSessionId) return;
      renderFormError(
        this.collectionErrorTarget,
        isJinErrorDto(err) ? err.message : 'Could not create the collection.'
      );
    } finally {
      if (sessionId === this.collectionSessionId) {
        this.collectionSubmitting = false;
        this.collectionModalTarget.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled = false;
      }
    }
  }

  closeCollection(): void {
    this.collectionSessionId += 1;
    this.collectionSubmitting = false;
    this.collectionEditTarget = null;
    for (const control of [this.collectionNameInputTarget, this.collectionFilterInputTarget, this.collectionFilterValueInputTarget, this.collectionSortInputTarget, this.collectionDirectionInputTarget]) control.disabled = false;
    this.collectionModalTarget.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled = false;
    this.collectionModalTarget.close();
  }

  renameCollection(id: string): void {
    const collection = this.collections.find((candidate) => candidate.id === id);
    if (!collection) return;
    this.collectionRenameTarget = collection;
    this.renameCollectionInputTarget.value = collection.name;
    clearFormError(this.renameCollectionErrorTarget);
    this.renameCollectionModalTarget.showModal();
    this.renameCollectionInputTarget.focus();
  }

  async submitRenameCollection(event: Event): Promise<void> {
    event.preventDefault();
    const target = this.collectionRenameTarget;
    const name = this.renameCollectionInputTarget.value.trim();
    if (!target || !name) {
      renderFormError(this.renameCollectionErrorTarget, 'Collection name is required.');
      return;
    }
    try {
      await renameCollectionInvoke(target.id, name);
      this.renameCollectionModalTarget.close();
      this.collectionRenameTarget = null;
      await this.loadCollections();
      this.updateScopeTitle();
    } catch (err: unknown) {
      renderFormError(
        this.renameCollectionErrorTarget,
        isJinErrorDto(err) ? err.message : 'Could not rename the collection.'
      );
    }
  }

  closeRenameCollection(): void {
    this.collectionRenameTarget = null;
    this.renameCollectionModalTarget.close();
  }

  deleteCollection(id: string): void {
    const collection = this.collections.find((candidate) => candidate.id === id);
    if (!collection) return;
    this.collectionDeleteTarget = collection;
    this.deleteCollectionMessageTarget.textContent = `Delete "${collection.name}"?`;
    this.deleteCollectionModalTarget.showModal();
  }

  async confirmDeleteCollection(): Promise<void> {
    const target = this.collectionDeleteTarget;
    if (!target) return;
    try {
      await deleteCollectionInvoke(target.id);
      this.deleteCollectionModalTarget.close();
      this.collectionDeleteTarget = null;
      const wasActive = this.currentCollectionId === target.id;
      if (wasActive) {
        this.currentCollectionId = null;
        this.currentFolder = undefined;
        this.updateScopeTitle();
      }
      await this.loadCollections();
      if (wasActive) await this.loadList({});
    } catch (err: unknown) {
      this.dispatch('error', {
        detail: isJinErrorDto(err) ? err : { message: 'Could not delete the collection.' },
        prefix: 'app',
        bubbles: true,
      });
    }
  }

  closeDeleteCollection(): void {
    this.collectionDeleteTarget = null;
    this.deleteCollectionModalTarget.close();
  }

  // ── List actions ──────────────────────────────────────────────────────────

  /**
   * loadList — invoke list_notes, transform, and render.
   * Called on connect and when filters change.
   */
  async loadList(filter: NotesFilter): Promise<void> {
    if (this.searchInputTarget.value.trim()) {
      await this.runSearch(this.searchInputTarget.value.trim(), ++this.listRequestId);
      return;
    }
    const requestId = ++this.listRequestId;
    const el = this.viewElements;
    showListLoading(el);
    this.resultCountTarget.textContent = 'Loading…';

    try {
      const notes = await listNotes({ tag: filter.tag, folder: filter.folder });
      if (requestId !== this.listRequestId) return;
      hideListLoading(el);

      const filtered = filterNotesList(notes, filter);
      const sorted = sortNotesList(filtered);
      this.renderList(sorted);
    } catch (err: unknown) {
      if (requestId !== this.listRequestId) return;
      hideListLoading(el);
      this.resultCountTarget.textContent = 'Unavailable';
      if (isJinErrorDto(err)) {
        this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
      } else {
        console.error('[NotesController] unexpected error loading notes:', err);
      }
    }
  }

  /** Reload the selected collection or the selected folder/all-notes list. */
  private async loadActiveList(): Promise<void> {
      const query = this.searchInputTarget.value.trim();
      if (this.showingArchive || this.showingDeleted) {
        const requestId = ++this.listRequestId;
        showListLoading(this.viewElements);
        this.resultCountTarget.textContent = 'Loading…';
        try {
          const notes = await listNotes({ include_deleted: true });
          if (requestId !== this.listRequestId || (!this.showingArchive && !this.showingDeleted)) return;
          hideListLoading(this.viewElements);
          const normalized = query.toLocaleLowerCase();
          const status = this.showingDeleted ? 'deleted' : 'archived';
          this.renderList(sortNotesList(notes.filter(note => note.status === status && (!normalized || `${note.title} ${note.excerpt ?? ''}`.toLocaleLowerCase().includes(normalized)))));
        } catch (err: unknown) {
          if (requestId !== this.listRequestId) return;
          hideListLoading(this.viewElements);
          this.resultCountTarget.textContent = 'Unavailable';
          this.dispatch('error', { detail: isJinErrorDto(err) ? err : toSyntheticErrorDto(err, this.showingDeleted ? 'Load deleted notes' : 'Load archived notes'), prefix: 'app', bubbles: true });
        }
        return;
      }
      if (query) {
        await this.runSearch(query, ++this.listRequestId);
        return;
      }
      if (this.currentCollectionId) {
        const requestId = ++this.listRequestId;
        const collectionId = this.currentCollectionId;
        const el = this.viewElements;
        showListLoading(el);
        this.resultCountTarget.textContent = 'Loading…';
        try {
          const notes = await evaluateCollection(collectionId);
          if (requestId !== this.listRequestId || this.currentCollectionId !== collectionId) return;
          hideListLoading(el);
          this.renderList(notes);
        } catch (err: unknown) {
          if (requestId !== this.listRequestId) return;
          hideListLoading(el);
          this.resultCountTarget.textContent = 'Unavailable';
          if (isJinErrorDto(err)) {
            this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
          } else {
            console.error('[NotesController] unexpected error evaluating collection:', err);
          }
        }
        return;
      }
      await this.loadList({ folder: this.currentFolder });
    }

    private renderList(notes: Parameters<typeof renderNotesList>[2]): void {
      this.listedNotes = new Map(notes.map(note => [note.id, note]));
      const searching = Boolean(this.searchInputTarget.value.trim());
      const count = `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`;
      const collection = this.collections.find(candidate => candidate.id === this.currentCollectionId);
      this.resultCountTarget.textContent = count;
      this.updateScopeTitle();
      this.scopeDescriptionTarget.textContent = this.showingDeleted
        ? 'Deleted notes can be restored here.'
        : searching
        ? 'Across all notes'
        : collection
          ? this.collectionRuleDescription(collection.query.filter)
          : this.currentFolder !== undefined
            ? `Folder · ${this.currentFolder || 'Notes'}`
            : '';
      this.scopeDescriptionTarget.hidden = !this.scopeDescriptionTarget.textContent;
      this.emptyStateTarget.querySelector('p')!.textContent = this.showingDeleted
        ? 'No recently deleted notes.'
        : searching
        ? 'No notes match this search.'
        : collection
          ? 'No notes match this collection yet.'
          : this.currentFolder !== undefined
            ? 'No notes in this folder yet.'
            : 'No notes yet.';
      renderNotesList(this.viewElements, this.viewTemplates, notes, (kind, id) => {
        if (kind === 'notes') {
          if (id === this.currentNoteId && this.editorHandle && this.element.classList.contains('detail-open')) {
            this.editorHandle.focus();
            return;
          }
          this.returnNoteId = id;
          this.returnScrollTop = this.explorerBodyTarget.scrollTop;
          this.returnScopeKey = this.explorerScopeKey();
          void this.loadDetail(id);
        } else {
          this.navigateTo(kind, id);
        }
      }, {
        showFolder: searching || this.currentFolder === undefined || Boolean(collection),
        tagNames: this.noteTagNames,
        tagColors: this.noteTagColors,
        contextMenu: { tags: this.noteContextTags, folders: this.contextMenuFolders() },
        onRestoreDeleted: this.showingDeleted ? note => { void this.restoreDeletedNoteFromTrash(note.id, note.revision); } : undefined,
      });
      this.updateLibrarySelection();
      initIcons();
    }

    /** Debounce literal-only FTS requests; stale responses never repaint the list. */
    onSearchInput(): void {
      const query = this.searchInputTarget.value.trim();
      const requestId = ++this.listRequestId;
      if (this.searchTimer !== null) {
        clearTimeout(this.searchTimer);
        this.searchTimer = null;
      }
      if (!query) {
        this.updateScopeTitle();
        void this.loadActiveList();
        return;
      }
      this.updateScopeTitle();
      this.scopeDescriptionTarget.hidden = false;
      this.scopeDescriptionTarget.textContent = this.showingArchive ? 'In the archive' : 'Across all notes';
      this.resultCountTarget.textContent = 'Searching…';
      showListLoading(this.viewElements);
      this.searchTimer = setTimeout(() => {
        this.searchTimer = null;
        if (this.showingArchive) void this.loadActiveList();
        else void this.runSearch(query, requestId);
      }, 250);
    }

    onSearchKeydown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (!this.searchInputTarget.value) return;
      this.searchInputTarget.value = '';
      this.onSearchInput();
      this.searchInputTarget.focus();
    }

    private async runSearch(query: string, requestId: number): Promise<void> {
      if (requestId !== this.listRequestId || this.searchInputTarget.value.trim() !== query) return;
      showListLoading(this.viewElements);
      this.resultCountTarget.textContent = 'Searching…';
      try {
        const notes = await searchNotes(query);
        // The user may have typed, cleared, or switched scope while the bridge
        // request was in flight. Do not let an old result replace their list.
        if (requestId !== this.listRequestId || this.searchInputTarget.value.trim() !== query) return;
        hideListLoading(this.viewElements);
        this.renderList(sortNotesList(filterNotesList(notes, {})));
      } catch (err: unknown) {
        if (requestId !== this.listRequestId) return;
        hideListLoading(this.viewElements);
        this.resultCountTarget.textContent = 'Search unavailable';
        if (isJinErrorDto(err)) {
          this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
        } else {
          console.error('[NotesController] unexpected error searching notes:', err);
        }
      }
    }

  // ── Detail actions ────────────────────────────────────────────────────────

  /**
   * openDetail — handle jin:open-detail event from RouterController.
   * data-action="jin:open-detail->notes#openDetail" on the section element.
   */
  openDetail(event: Event): void {
    const ce = event as CustomEvent<{ id: string }>;
    if (!ce.detail?.id) return;
    void this.loadDetail(ce.detail.id);
  }

  /**
   * showList — go back to the list view (back button).
   * data-action="click->notes#showList" on the back button.
   */
  showList(): void {
    if (this.conflictActive) {
      this.conflictStatusTarget.textContent = 'Resolve the conflict before leaving this note.';
      this.conflictPanelTarget.focus();
      return;
    }
    this.detailPanelTarget.classList.add('hidden');
    this.element.classList.remove('detail-open');
    this.element.classList.remove('notes-split');
    this.listPanelTarget.classList.remove('hidden');
    this.updateLibrarySelection();
    const noteId = this.returnNoteId;
    const scrollTop = this.returnScrollTop;
    const scopeKey = this.returnScopeKey;
    this.returnNoteId = null;
    if (noteId && scopeKey === this.explorerScopeKey()) {
      requestAnimationFrame(() => {
        if (scopeKey !== this.explorerScopeKey() || !this.element.isConnected || this.listPanelTarget.classList.contains('hidden') || this.element.classList.contains('hidden')) return;
        this.explorerBodyTarget.scrollTop = scrollTop;
        const row = Array.from(this.listTarget.querySelectorAll<HTMLButtonElement>('[data-note-id]'))
          .find(candidate => candidate.dataset.noteId === noteId);
        (row ?? this.scopeTitleTarget).focus({ preventScroll: true });
      });
    }
  }

  /**
   * Leave a detail view only when it is safe to do so. A stale-write panel owns
   * an unsaved local draft, so navigation cannot silently discard it.
   */
  private async leaveDetailForScope(selectionId?: number): Promise<boolean> {
    if (this.conflictActive) {
      this.conflictStatusTarget.textContent = 'Resolve the conflict before changing note scope.';
      this.conflictPanelTarget.focus();
      return false;
    }
    this.detailRequestId += 1;
    const editor = this.editorHandle;
    if (editor) {
      await editor.flush();
      if (selectionId !== undefined && selectionId !== this.scopeSelectionId) return false;
      // Give metadata handlers that were already awaiting the same flush a
      // chance to register their mutation before we replace note identity.
      await Promise.resolve();
      await this.noteMutation;
      if (selectionId !== undefined && selectionId !== this.scopeSelectionId) return false;
      if (this.editorHandle !== editor || this.conflictActive) return false;
      editor.destroy();
      this.editorHandle = null;
      this.currentNoteId = null;
      this.lastSavedBody = '';
    }
    if (selectionId !== undefined && selectionId !== this.scopeSelectionId) return false;
    this.returnNoteId = null;
    this.showList();
    return true;
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private async loadDetail(id: string): Promise<void> {
    if (this.conflictActive) {
      this.conflictStatusTarget.textContent = id === this.currentNoteId
        ? 'Resolve the conflict before reloading this note.'
        : 'Resolve the conflict before opening another note.';
      this.conflictPanelTarget.focus();
      return;
    }
    const requestId = ++this.detailRequestId;
    const el = this.viewElements;

    this.closeHistory();

    // ── Flush + destroy the outgoing editor before switching notes ────────────
    // This ensures any unsaved changes in the PREVIOUS note are persisted before
    // we re-mount for the new note. The caret-safe invariant requires that mount/
    // destroy only happen here, NEVER on the autosave path (§5 / R1 spec).
    if (this.editorHandle) {
      await this.editorHandle.flush();
      if (requestId !== this.detailRequestId) return;
      await Promise.resolve();
      // Body flushes and metadata edits share one queue. Do not replace the
      // mounted note identity until every outgoing revision has settled.
      await this.noteMutation;
      if (requestId !== this.detailRequestId || this.conflictActive) return;
      this.editorHandle.destroy();
      this.editorHandle = null;
    } else {
      await this.noteMutation;
      if (requestId !== this.detailRequestId) return;
    }
    this.currentNoteId = null;
    this.currentNoteRevision = undefined;
    this.lastSavedBody = '';

    // Window width changes presentation without replacing the live editor.
    this.detailPanelTarget.classList.remove('hidden');
    this.element.classList.add('detail-open');
    this.updateLibraryLayout();

    // Show detail loading state.
    el.detailLoadingState.classList.remove('hidden');
    el.detailNotFoundState.classList.add('hidden');
    el.detailContent.classList.add('hidden');

    // item 3: clear breadcrumb while loading; item 1: clear stale action buttons.
    this.detailBreadcrumbTarget.textContent = '';
    this.detailActionsTarget.innerHTML = '';

    try {
      const [note, tagMetadata] = await Promise.all([
        getNoteById(id),
        Promise.resolve().then(() => listTags()).then(tags => tags ?? []).catch(() => []),
      ]);
      if (requestId !== this.detailRequestId) return;

      // Track state for onSave (dirty-check baseline — the LOADED body, not re-fetched).
      this.currentNoteId = note.id;
      this.updateLibrarySelection();
      this.lastSavedBody = note.body_markdown ?? '';
      this.currentNoteRevision = note.revision ?? undefined;
      this.noteTagNames = Object.fromEntries(tagMetadata.map(tag => [tag.slug, tag.name]));
      this.noteTagColors = Object.fromEntries(tagMetadata.map(tag => [tag.slug, tag.color]));

      el.detailLoadingState.classList.add('hidden');
      el.detailContent.classList.remove('hidden');

      // Mount the CM6 editor via renderNoteDetail and store the handle.
      // The handle is the ONLY way to interact with the editor after mounting.
      this.editorHandle = renderNoteDetail(
        el,
        this.viewTemplates,
        note,
        (kind, targetId) => { this.navigateTo(kind, targetId); },
        (noteId, targetId) => { this.openAttachDialog(noteId, targetId); },
        (sourceId, targetId) => { this.openLinkDialog(sourceId, targetId); },
        async (body) => { await this.onSave(note.id, body); },
        async (newTitle) => { await this.onTitleSave(note.id, newTitle); },
        (noteId) => { void this.addAttachment(noteId); },
        async (name, bytes) => await this.importInlineImage(note.id, name, bytes),
        (noteId) => { void this.openHistory(noteId); },
        async (addTags, removeTags) => { await this.updateTags(note.id, addTags, removeTags); },
        excerpt => { void this.createSelectionTask(note.id, excerpt); },
        (noteId) => { void this.deleteCurrentNote(noteId); },
        (noteId, archived) => { void this.toggleArchiveNote(noteId, archived); },
        Object.fromEntries(tagMetadata.map(tag => [tag.slug, tag.name])),
        Object.fromEntries(tagMetadata.map(tag => [tag.slug, tag.color])),
      );

      // item 3: set breadcrumb from currentFolder (controller state, not note DTO —
      // NoteDto.folder_path is null on get_note). Falls back to "Notes" at root or
      // when no folder context is set (deep-link / backlink navigation).
      this.detailBreadcrumbTarget.textContent = this.currentFolder
        ? `Notes / ${this.currentFolder.replace(/\//g, ' / ')}`
        : 'Notes';

      initIcons();
    } catch (err: unknown) {
      if (requestId !== this.detailRequestId) return;
      el.detailLoadingState.classList.add('hidden');
      if (isJinErrorDto(err) && err.code === 3) {
        el.detailNotFoundState.classList.remove('hidden');
      } else if (isJinErrorDto(err)) {
        this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
      } else {
        console.error('[NotesController] unexpected error loading note detail:', err);
      }
    }
  }

  /**
   * onSave — caret-safe autosave handler (replaces the old commitBody).
   *
   * Called by the CM6 module's debounced autosave (600 ms) or on flush.
   * Critically: this method NEVER calls renderNoteDetail / setDoc / getNoteById.
   * The editor is NOT re-mounted here — only metadata is updated via targeted DOM.
   * This is the §5 / R1 guard: re-mounting here would destroy the caret.
   *
   * Flow:
   *  1. Stale-closure guard (different note now open → discard).
   *  2. Dirty-check vs lastSavedBody (no-op if unchanged).
   *  3. editNote(id, { body }) — body-only, in-place overwrite.
   *  4. lastSavedBody = body (the SENT text — no re-fetch, no setDoc).
   *  5. Update the list-row date via targeted DOM from the returned NoteDto.
   *  6. On error: dispatch app:error; re-throw so the module shows "Save failed"
   *     and lastSavedBody stays unchanged (next flush retries).
   */
  private async onSave(id: string, body: string): Promise<void> {
    // 1. Stale-closure guard.
    if (id !== this.currentNoteId) return;
    // 2. Dirty-check.
    if (body === this.lastSavedBody) return;

    await this.enqueueNoteMutation(async () => {
      if (id !== this.currentNoteId || body === this.lastSavedBody) return;
      try {
        // 3. Save body-only (title/folder preserved by the in-place overwrite branch).
        const updated = await editNote(id, {
          body,
          expected_revision: this.currentNoteRevision,
        });

        if (id !== this.currentNoteId) return;

        // 4. Update lastSavedBody to the SENT text — NOT a re-fetch.
        //    A re-fetch + setDoc would clobber in-flight typing and move the caret.
        this.lastSavedBody = body;
        this.currentNoteRevision = updated.revision ?? undefined;

        // Refresh only the library metadata, leaving its focused row, scroll,
        // and the mounted editor intact while typing continues.
        const row = this.listTarget.querySelector<HTMLElement>(`[data-note-id="${id}"]`)?.closest('.browse-row');
        const dateEl = row?.querySelector('.note-row__date');
        if (dateEl && updated.updated) {
          dateEl.textContent = formatNoteDate(updated.updated);
          dateEl.setAttribute('datetime', updated.updated);
        }
        const snippet = row?.querySelector('.note-row__snippet');
        if (snippet) {
          const excerpt = updated.excerpt ?? deriveNoteExcerpt(updated.body_markdown ?? body);
          snippet.textContent = excerpt || 'No preview';
          snippet.classList.toggle('is-empty', !excerpt);
        }
      } catch (err: unknown) {
        if (id !== this.currentNoteId) return;
        // Keep the mounted editor and local body intact on failure.
        if (isJinErrorDto(err) && err.code === 4) {
          this.presentConflict(id, body, err);
        } else if (isJinErrorDto(err)) {
          this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
        } else {
          console.error('[NotesController] unexpected error saving note body:', err);
        }
        throw err;
      }
    });
  }

  /**
   * onTitleSave — caret-safe title-rename handler (NN-1).
   *
   * Called by the inline title input's blur/Enter commit path (via the onTitleSave
   * callback wired in renderNoteDetail). Mirrors onSave's targeted-DOM pattern:
   *   1. Defensive flush — drain any pending body save before rename.
   *   2. editNote(id, { title }) — ULID preserved; body-save still routes by ULID.
   *   3. Targeted DOM: update the list-row .browse-row__title + aria-label + date.
   *
   * CRITICAL (caret-safe): does NOT call renderNoteDetail; does NOT touch editorHandle
   * identity. The CM6 body editor stays mounted with the same EditorView (§5 / D-CARET-SAFE).
   */
  private async onTitleSave(id: string, newTitle: string): Promise<void> {
    if (id !== this.currentNoteId) return;
    // Drain pending prose before appending the title revision to the same queue.
    await this.editorHandle?.flush();
    await this.enqueueNoteMutation(async () => {
      if (id !== this.currentNoteId) return;
      try {
        const updated = await editNote(id, {
          title: newTitle,
          expected_revision: this.currentNoteRevision,
        });
        if (id !== this.currentNoteId) return;
        this.currentNoteRevision = updated.revision ?? undefined;

        const rowInner = document.querySelector<HTMLElement>(
          `.browse-row__inner[data-note-id="${id}"]`,
        );
        if (rowInner) {
          const row = rowInner.closest('.browse-row');
          const rowTitleEl = row?.querySelector('.browse-row__title');
          if (rowTitleEl) rowTitleEl.textContent = noteDisplayTitle(newTitle);
          if (updated.updated) {
            const dateEl = row?.querySelector('.note-row__date');
            if (dateEl) dateEl.textContent = formatNoteDate(updated.updated);
          }
          rowInner.setAttribute('aria-label', noteDisplayTitle(newTitle));
        }
        this.updateCurrentNoteActionLabels(newTitle);
      } catch (err: unknown) {
        if (id !== this.currentNoteId) return;
        if (isJinErrorDto(err) && err.code === 4) {
          this.presentConflict(id, this.editorHandle?.getDoc() ?? this.lastSavedBody, err);
        } else if (isJinErrorDto(err)) {
          this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
        } else {
          console.error('[NotesController] unexpected error saving note title:', err);
        }
        throw err;
      }
    });
  }

  /** Keep detail-toolbar accessible names synchronized without remounting CM6. */
  private updateCurrentNoteActionLabels(title: string): void {
    const displayTitle = noteDisplayTitle(title);
    this.detailActionsTarget
      .querySelector<HTMLButtonElement>(`[data-note-id="${this.currentNoteId}"]`)
      ?.setAttribute('aria-label', `Attach "${displayTitle}" to an event`);
    this.detailActionsTarget
      .querySelector<HTMLButtonElement>('button[aria-label^="Delete "]')
      ?.setAttribute('aria-label', `Delete “${displayTitle}”`);
  }

  /** Update note-local tags without rebuilding the editor or losing its caret. */
  private async updateTags(id: string, addTags: string[], removeTags: string[]): Promise<void> {
    if (id !== this.currentNoteId || (addTags.length === 0 && removeTags.length === 0)) return;
    await this.editorHandle?.flush();
    await this.enqueueNoteMutation(async () => {
      if (id !== this.currentNoteId) return;
      try {
        const updated = await editNote(id, {
          add_tags: addTags,
          rm_tags: removeTags,
          expected_revision: this.currentNoteRevision,
        });
        if (id !== this.currentNoteId) return;
        this.currentNoteRevision = updated.revision ?? undefined;
      } catch (err: unknown) {
        if (id !== this.currentNoteId) return;
        if (isJinErrorDto(err) && err.code === 4) {
          this.presentConflict(id, this.editorHandle?.getDoc() ?? this.lastSavedBody, err);
        } else if (isJinErrorDto(err)) {
          this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
        }
        throw err;
      }
    });
  }

  private enqueueNoteMutation(run: () => Promise<void>): Promise<void> {
    const pending = this.noteMutation.then(run, run);
    this.noteMutation = pending.catch(() => {});
    return pending;
  }

  // ── Attachments, recovery, and local conflicts ─────────────────────────────

  /**
   * Import a user-selected file into the managed asset store and insert its
   * inert Markdown reference at the current CM6 selection. This is distinct
   * from the semantic "Attach to Event" action.
   */
  private async addAttachment(noteId: string): Promise<void> {
    if (noteId !== this.currentNoteId || !this.editorHandle || this.conflictActive) return;
    const editor = this.editorHandle;
    const selection = editor.getView().state.selection.main;
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        directory: false,
        multiple: false,
        title: 'Add attachment',
      });
      if (!selected) return;
      const source = typeof selected === 'string' ? selected : selected[0];
      if (!source) return;
      const asset = await importAttachment(source);
      // The native picker is async. Insert exactly where the writing cursor was
      // when it opened, but never into a note switched while it was open.
      if (noteId !== this.currentNoteId || this.editorHandle !== editor) return;
      const view = editor.getView();
      const anchor = Math.min(selection.anchor, view.state.doc.length);
      const head = Math.min(selection.head, view.state.doc.length);
      view.dispatch({ selection: { anchor, head } });
      const filename = this.escapeMarkdownLinkLabel(asset.original_names[0] || 'attachment');
      const isImage = typeof asset.mime === 'string' && /^image\/(?:png|jpeg|gif|webp)$/.test(asset.mime);
      const reference = `${isImage ? '!' : ''}[${filename}](jin-asset://sha256/${asset.sha256})`;
      if (isImage) editor.insertManagedImages([reference]);
      else editor.insertText(reference);
    } catch (err: unknown) {
      if (isJinErrorDto(err)) {
        this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
      } else {
        console.error('[NotesController] unexpected error importing attachment:', err);
      }
    }
  }

  /** Store clipboard and dropped images in the same canonical asset store as picker files. */
  private async importInlineImage(noteId: string, name: string, bytes: number[]): Promise<string | null> {
    if (noteId !== this.currentNoteId || this.conflictActive) return null;
    try {
      const asset = await importImageBytes(name, bytes);
      const label = this.escapeMarkdownLinkLabel(asset.original_names[0] || name || 'image');
      return `![${label}](jin-asset://sha256/${asset.sha256})`;
    } catch (err: unknown) {
      if (isJinErrorDto(err)) this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
      else console.error('[NotesController] unexpected error importing inline image:', err);
      return null;
    }
  }

  private escapeMarkdownLinkLabel(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
  }

  async openHistory(noteId: string | Event = this.currentNoteId ?? ''): Promise<void> {
    if (noteId instanceof Event) noteId = this.currentNoteId ?? '';
    if (!noteId || noteId !== this.currentNoteId) return;
    this.selectedHistoryRevision = null;
    const requestId = ++this.historyRequestId;
    this.revokeHistoryMedia?.();
    this.revokeHistoryMedia = null;
    this.restoreRevisionButtonTarget.disabled = true;
    this.historyRevisionListTarget.replaceChildren();
    this.historyRevisionSelectTarget.replaceChildren(new Option('Choose a revision', ''));
    this.historyPreviewTarget.textContent = '';
    this.historyStatusTarget.textContent = 'Loading revisions…';
    delete this.historyStatusTarget.dataset.previewReady;
    this.historyModalTarget.showModal();
    try {
      const revisions = await listNoteRevisions(noteId);
      if (requestId !== this.historyRequestId || noteId !== this.currentNoteId || !this.historyModalTarget.open) return;
      this.historyStatusTarget.textContent = revisions.length
        ? 'Select a revision to preview it before restoring.'
        : 'No saved revisions are available.';
      for (const revision of [...revisions].sort((a, b) => b - a)) {
        this.historyRevisionSelectTarget.append(new Option(`Revision ${revision}`, String(revision)));
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'notes-history__revision btn-secondary';
        button.textContent = `Revision ${revision}`;
        button.setAttribute('aria-current', 'false');
        button.addEventListener('click', () => { void this.previewHistoryRevision(noteId, revision); });
        this.historyRevisionListTarget.appendChild(button);
      }
    } catch (err: unknown) {
      if (requestId !== this.historyRequestId || noteId !== this.currentNoteId || !this.historyModalTarget.open) return;
      this.historyStatusTarget.textContent = isJinErrorDto(err)
        ? err.message
        : 'Could not load revision history.';
    }
  }

  private async previewHistoryRevision(noteId: string, revision: number): Promise<void> {
    const requestId = ++this.historyRequestId;
    this.selectedHistoryRevision = revision;
    this.historyRevisionSelectTarget.value = String(revision);
    this.restoreRevisionButtonTarget.disabled = true;
    this.revokeHistoryMedia?.();
    this.revokeHistoryMedia = null;
    this.historyPreviewTarget.replaceChildren();
    for (const button of this.historyRevisionListTarget.querySelectorAll<HTMLButtonElement>('.notes-history__revision')) {
      button.setAttribute('aria-current', String(button.textContent === `Revision ${revision}`));
    }
    this.historyStatusTarget.textContent = `Loading revision ${revision} snapshot…`;
    delete this.historyStatusTarget.dataset.previewReady;
    try {
      const preview = await previewNoteRevision(noteId, revision);
      if (this.selectedHistoryRevision !== revision || requestId !== this.historyRequestId || !this.historyModalTarget.open) return;
      this.restoreRevisionButtonTarget.disabled = false;
      // Markdown passes the same sanitizer chokepoint as Reading view. Assets
      // can only hydrate through the verified image-byte bridge.
      const titleContext = document.createElement('p');
      titleContext.className = 'notes-history__preview-title';
      titleContext.textContent = preview.title;
      const metadata = document.createElement('p');
      metadata.className = 'notes-history__preview-meta';
      metadata.textContent = `Revision ${preview.revision} · ${formatNoteDate(preview.updated)}`;
      metadata.title = preview.updated;
      metadata.setAttribute('aria-label', `Revision ${preview.revision}, updated ${preview.updated}`);
      const writingBody = document.querySelector<HTMLElement>('.note-detail__body');
      this.historyPreviewTarget.dataset.writingAppearance = writingBody?.dataset.writingAppearance ?? 'serif';
      applyNotesContentContract(this.historyPreviewTarget, 'history');
      this.historyPreviewTarget.replaceChildren(titleContext, metadata, renderMarkdownFragment(preview.body_markdown));
      if (this.historyPreviewTarget.querySelector('.jin-asset-placeholder')) {
        void hydrateManagedImages(this.historyPreviewTarget, resolveImageAttachment).then((revoke) => {
          if (requestId === this.historyRequestId && this.selectedHistoryRevision === revision && noteId === this.currentNoteId && this.historyModalTarget.open) this.revokeHistoryMedia = revoke;
          else revoke();
        });
      }
      this.historyStatusTarget.textContent = `Previewing revision ${revision} snapshot.`;
      this.historyStatusTarget.dataset.previewReady = 'true';
    } catch (err: unknown) {
      if (
        requestId !== this.historyRequestId ||
        this.selectedHistoryRevision !== revision ||
        noteId !== this.currentNoteId ||
        !this.historyModalTarget.open
      ) return;
      this.selectedHistoryRevision = null;
      delete this.historyStatusTarget.dataset.previewReady;
      this.historyRevisionSelectTarget.value = '';
      for (const button of this.historyRevisionListTarget.querySelectorAll<HTMLButtonElement>('.notes-history__revision')) button.setAttribute('aria-current', 'false');
      this.historyStatusTarget.textContent = isJinErrorDto(err)
        ? err.message
        : 'Could not preview this revision.';
    }
  }

  selectHistoryRevision(): void {
    const revision = Number(this.historyRevisionSelectTarget.value);
    if (!this.historyRevisionSelectTarget.value || !Number.isInteger(revision) || !this.currentNoteId) {
      this.selectedHistoryRevision = null;
      this.restoreRevisionButtonTarget.disabled = true;
      return;
    }
    void this.previewHistoryRevision(this.currentNoteId, revision);
  }

  closeHistory(): void {
    // JSDOM does not implement HTMLDialogElement.close; browsers do.  Keeping
    // the guard also makes teardown safe if the history dialog is unavailable.
    if (typeof this.historyModalTarget.close === 'function') this.historyModalTarget.close();
    this.selectedHistoryRevision = null;
    this.historyRequestId += 1;
    this.revokeHistoryMedia?.();
    this.revokeHistoryMedia = null;
  }

  requestRestoreRevision(): void {
    if (this.selectedHistoryRevision === null || this.restoreRevisionButtonTarget.disabled) return;
    this.restoreRevisionMessageTarget.textContent =
      `Restore revision ${this.selectedHistoryRevision}? The current note is preserved as a new revision.`;
    this.restoreRevisionConfirmModalTarget.showModal();
  }

  closeRestoreRevisionConfirm(): void {
    this.restoreRevisionConfirmModalTarget.close();
  }

  async confirmRestoreRevision(): Promise<void> {
    const noteId = this.currentNoteId;
    const revision = this.selectedHistoryRevision;
    if (!noteId || revision === null) return;
    try {
      // A normal history restore promises to retain the present note as a new
      // revision, including any debounced CM6 edits. A conflict draft stays
      // paused and is never flushed implicitly.
      if (!this.conflictActive) await this.editorHandle?.flush();
      await restoreNoteRevision(noteId, revision, this.currentNoteRevision);
      this.restoreRevisionConfirmModalTarget.close();
      this.closeHistory();
      this.disposeEditorWithoutSaving();
      this.clearConflict();
      await this.loadActiveList();
      await this.loadDetail(noteId);
    } catch (err: unknown) {
      this.restoreRevisionConfirmModalTarget.close();
      if (isJinErrorDto(err) && err.code === 4) {
        this.presentConflict(noteId, this.editorHandle?.getDoc() ?? this.lastSavedBody, err);
      } else if (isJinErrorDto(err)) {
        this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
      } else {
        console.error('[NotesController] unexpected error restoring revision:', err);
      }
    }
  }

  private presentConflict(id: string, draft: string, error: unknown): void {
    if (id !== this.currentNoteId) return;
    this.conflictActive = true;
    this.conflictDraft = draft;
    this.editorHandle?.setAutosavePaused(true);
    this.conflictPanelTarget.classList.remove('hidden');
    const detail = isJinErrorDto(error) ? error.details : undefined;
    this.conflictMessageTarget.textContent = detail && 'current_revision' in detail
      ? `The latest version is revision ${detail.current_revision}; your draft began from revision ${detail.expected_revision}.`
      : 'The latest saved version differs from the version you were editing.';
    this.conflictStatusTarget.textContent = '';
  }

  requestConflictReload(): void {
    if (!this.conflictActive) return;
    this.conflictReloadModalTarget.showModal();
  }

  closeConflictReload(): void {
    this.conflictReloadModalTarget.close();
  }

  async confirmConflictReload(): Promise<void> {
    const noteId = this.currentNoteId;
    if (!noteId) return;
    this.conflictReloadModalTarget.close();
    // This is the only path that discards the local editor document.
    this.discardConflictDraft();
    await this.loadDetail(noteId);
    await this.loadActiveList();
  }

  async copyConflictDraft(): Promise<void> {
    const draft = this.editorHandle?.getDoc() ?? this.conflictDraft;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(draft);
      } else {
        const fallback = document.createElement('textarea');
        fallback.value = draft;
        fallback.setAttribute('readonly', '');
        fallback.style.position = 'fixed';
        fallback.style.opacity = '0';
        document.body.appendChild(fallback);
        fallback.select();
        const copied = document.execCommand('copy');
        fallback.remove();
        if (!copied) throw new Error('Clipboard copy was rejected');
      }
      this.conflictStatusTarget.textContent = 'Local draft copied.';
    } catch {
      this.conflictStatusTarget.textContent = 'Could not copy the local draft. Select and copy it from the editor instead.';
    }
  }

  private clearConflict(): void {
    this.conflictActive = false;
    this.conflictDraft = '';
    this.editorHandle?.setAutosavePaused(false);
    this.conflictPanelTarget.classList.add('hidden');
    this.conflictMessageTarget.textContent = '';
    this.conflictStatusTarget.textContent = '';
  }

  /**
   * Explicitly discard a paused conflict draft. Destroying before unpausing is
   * essential: `flush()` restores its pending flag after a rejected save, so
   * resuming first would silently retry and overwrite during the reload flow.
   */
  private discardConflictDraft(): void {
    this.disposeEditorWithoutSaving();
    this.clearConflict();
  }

  /** Tear down an editor after an explicit replacement without invoking flush(). */
  private disposeEditorWithoutSaving(): void {
    const editor = this.editorHandle;
    this.editorHandle = null;
    editor?.destroy();
  }

  /**
   * newNote — create a note in the current folder, open it, and focus the title.
   *
   * NN-2 folder rule (owner-locked):
   *   currentFolder undefined (no selection) → folder = '' (root / "Notes")
   *   currentFolder 'Work' → folder = 'Work'
   *
   * data-action="click->notes#newNote" on the compose button.
   */
  async newNote(): Promise<void> {
    if (this.conflictActive) {
      this.conflictStatusTarget.textContent = 'Resolve the conflict before creating another note.';
      return;
    }
    const folder = this.currentFolder ?? '';
    try {
      const note = await createNote({ title: '', body: '', tags: [], folder });
      await this.loadActiveList();
      await this.loadDetail(note.id);
      // Focus + select-all so the user can immediately type a name.
      const titleInput = this.detailContentTarget.querySelector<HTMLTextAreaElement>(
        '.browse-detail__title'
      );
      if (titleInput) {
        titleInput.focus();
        titleInput.select();
      }
    } catch (err: unknown) {
      if (isJinErrorDto(err)) {
        this.dispatch('error', { detail: err, prefix: 'app', bubbles: true });
      } else {
        console.error('[NotesController] unexpected error creating note:', err);
      }
    }
  }

  /**
   * navigateTo — dispatch jin:navigate so RouterController can open the target section.
   */
  private navigateTo(kind: 'notes' | 'tasks' | 'events', id: string): void {
    if (this.conflictActive) {
      this.conflictStatusTarget.textContent = 'Resolve the conflict before opening another item.';
      this.conflictPanelTarget.focus();
      return;
    }
    this.dispatch('navigate', {
      detail: { kind, id },
      prefix: 'jin',
      bubbles: true,
    });
  }

  private async createSelectionTask(noteId: string, excerpt: string): Promise<void> {
    if (this.conflictActive || noteId !== this.currentNoteId || !excerpt.trim()) return;
    try {
      await this.editorHandle?.flush();
      await this.noteMutation;
      if (this.conflictActive || noteId !== this.currentNoteId) return;
      openLinkedCreation({
        title: 'Create task from selection',
        locale: 'en',
        action: 'Create and open task',
        stayAction: 'Create task',
        initialTitle: excerpt.split('\n').find(line => line.trim())?.replace(/^\s*(?:[-*+]\s+(?:\[[ xX]\]\s*)?|#+\s*)/, '').trim().slice(0, 500) || '',
        explanation: 'The selected text becomes the task description. The task stays linked to this note.',
        excerpt,
        chooseList: true,
        submit: async input => {
          let result: Awaited<ReturnType<typeof createTaskFromNote>> | undefined;
          await this.enqueueNoteMutation(async () => {
            if (this.conflictActive || noteId !== this.currentNoteId || this.currentNoteRevision === undefined) {
              throw new Error('Reopen the source note before creating this task.');
            }
            try {
              result = await createTaskFromNote({
              operation_id: input.operationId,
              note_id: noteId,
              expected_revision: this.currentNoteRevision,
              title: input.title,
              excerpt,
              list: input.list,
              });
            } catch (error) {
              if (isJinErrorDto(error) && error.details?.type === 'stale_note') {
                this.presentConflict(noteId, this.editorHandle?.getDoc() ?? this.lastSavedBody, error);
              }
              throw error;
            }
            const returnedBody = result.note.body_markdown;
            if (typeof returnedBody === 'string' && returnedBody !== this.lastSavedBody) {
              this.presentConflict(noteId, this.editorHandle?.getDoc() ?? this.lastSavedBody, {
                code: 4,
                kind: 'sync_conflict',
                message: 'The task was created, and its source note changed elsewhere.',
                retriable: false,
                details: { type: 'stale_note', note_id: noteId, expected_revision: this.currentNoteRevision, current_revision: result.note.revision ?? this.currentNoteRevision },
              });
            } else this.currentNoteRevision = result.note.revision ?? undefined;
          });
          if (!result) throw new Error('The source note is unavailable.');
          return result;
        },
        onReturnToSource: () => {
          if (this.conflictActive) this.conflictPanelTarget.focus();
          else this.editorHandle?.focus();
        },
        onCreated: (result, openAfterCreate) => {
          this.dispatch('tasks-changed', { prefix: 'jin', bubbles: true });
          refreshNoteOutgoingLinks(this.viewElements, this.viewTemplates, result.note, (kind, id) => this.navigateTo(kind, id));
          if (openAfterCreate && !this.conflictActive) {
            this.navigateTo('tasks', result.task.id);
            return;
          }
          const footer = this.detailContentTarget.querySelector('.cm-footer');
          footer?.querySelector('.note-task-confirmation')?.remove();
          const confirmation = document.createElement('span');
          confirmation.className = 'note-task-confirmation';
          confirmation.setAttribute('role', 'status');
          confirmation.setAttribute('aria-live', 'polite');
          const label = document.createElement('span');
          label.textContent = 'Task created. ';
          const open = document.createElement('button');
          open.type = 'button';
          open.className = 'btn-secondary';
          open.textContent = `Open task: ${result.task.title}`;
          open.addEventListener('click', () => this.navigateTo('tasks', result.task.id));
          confirmation.append(label, open);
          footer?.append(confirmation);
          if (this.conflictActive) this.conflictPanelTarget.focus();
          else this.editorHandle?.focus();
        },
      });
    } catch (error) {
      this.dispatch('error', { detail: isJinErrorDto(error) ? error : toSyntheticErrorDto(error, 'Create task from selection'), prefix: 'app', bubbles: true });
    }
  }

  private async openAttachDialog(noteId: string, targetId: string): Promise<void> {
    if (this.conflictActive || noteId !== this.currentNoteId) {
      if (this.conflictActive) this.conflictPanelTarget.focus();
      return;
    }
    await this.editorHandle?.flush();
    await this.noteMutation;
    if (this.conflictActive || noteId !== this.currentNoteId) return;
    const noteTitle = this.detailContentTarget.querySelector<HTMLTextAreaElement>('.browse-detail__title')?.value || 'Untitled';
    this.dispatch('open-attach', {
      detail: { noteId, targetId, noteTitle, context: 'note-event' },
      prefix: 'jin',
      bubbles: true,
    });
  }

  /** Ask before soft-deleting the canonical record. */
  private deleteCurrentNote(noteId: string): void {
    if (this.conflictActive || noteId !== this.currentNoteId) return;
    const title = this.detailContentTarget.querySelector<HTMLTextAreaElement>('.browse-detail__title')?.value.trim() || 'Untitled';
    this.pendingDeleteNoteId = noteId;
    this.deleteNoteDialog?.updateMessage(`Delete “${title}”? It will leave your library and appear in Recently Deleted, where you can restore it.`);
    this.deleteNoteDialog?.open();
  }

  /**
   * Execute a row context-menu command without selecting its row or replacing
   * the editor for the note already open beside the library.
   */
  private async runNoteContextAction(action: NoteContextAction, noteId: string, value?: string): Promise<void> {
    try {
      if (action === 'delete') {
        if (noteId === this.currentNoteId) {
          this.deleteCurrentNote(noteId);
          return;
        }
        const note = await getNoteById(noteId);
        if (note.status === 'deleted') return;
        this.pendingDeleteNoteId = noteId;
        this.deleteNoteDialog?.updateMessage(`Delete “${noteDisplayTitle(note.title)}”? It will leave your library and appear in Recently Deleted, where you can restore it.`);
        this.deleteNoteDialog?.open();
        return;
      }

      if (!await this.flushCurrentNoteForContextAction(noteId)) return;

      const note = await getNoteById(noteId);
      if (note.id !== noteId) return;

      switch (action) {
        case 'new-in-folder': {
          if (note.status === 'deleted') return;
          const folder = this.listedNotes.get(noteId)?.folder_path ?? this.currentFolder ?? '';
          this.clearExplorerSearch();
          const created = await createNote({ title: '', body: '', tags: [], folder });
          // A new note is active. Move the library to its folder so it remains
          // visible when this command starts in Archive or a saved collection.
          this.currentCollectionId = null;
          this.showingArchive = false;
          this.showingDeleted = false;
          this.currentFolder = folder;
          this.updateScopeTitle();
          this.renderCollections();
          await this.loadFolders();
          await this.loadList({ folder });
          requestAnimationFrame(() => {
            const row = this.listTarget.querySelector<HTMLElement>(`[data-note-id="${created.id}"]`);
            row?.scrollIntoView({ block: 'nearest' });
            row?.focus();
          });
          return;
        }
        case 'reveal-folder': {
          const listed = this.listedNotes.get(noteId);
          if (!listed || note.status === 'deleted') return;
          const folder = listed.folder_path ?? '';
          this.currentCollectionId = null;
          this.showingArchive = false;
          this.showingDeleted = false;
          this.currentFolder = folder;
          this.clearExplorerSearch();
          this.updateScopeTitle();
          await this.loadFolders();
          await this.loadList({ folder });
          requestAnimationFrame(() => {
            const row = this.listTarget.querySelector<HTMLElement>(`[data-note-id="${noteId}"]`);
            row?.scrollIntoView({ block: 'nearest' });
            row?.focus();
          });
          return;
        }
        case 'duplicate': {
          if (note.status === 'deleted') return;
          const folder = this.listedNotes.get(noteId)?.folder_path ?? this.currentFolder ?? '';
          const body = noteId === this.currentNoteId ? this.editorHandle?.getDoc() ?? note.body_markdown ?? '' : note.body_markdown ?? '';
          const activeTitle = noteId === this.currentNoteId
            ? this.detailContentTarget.querySelector<HTMLTextAreaElement>('.browse-detail__title')?.value ?? note.title
            : note.title;
          await createNote({
            title: activeTitle.trim() ? `${activeTitle} copy` : 'Untitled copy',
            body,
            tags: note.tags,
            folder,
          });
          await this.loadFolders();
          await this.loadActiveList();
          return;
        }
        case 'rename':
          if (note.status === 'deleted') return;
          this.openContextRenameDialog(note);
          return;
        case 'attach':
          if (note.status === 'deleted') return;
          this.dispatch('open-attach', {
            detail: { noteId, targetId: '', noteTitle: noteDisplayTitle(note.title), context: 'note-event' },
            prefix: 'jin',
            bubbles: true,
          });
          return;
        case 'archive':
          if (note.status !== 'active') return;
          if (noteId === this.currentNoteId) {
            await this.toggleArchiveNote(noteId, false);
            return;
          }
          await archiveNote(noteId);
          await this.loadFolders();
          await this.loadActiveList();
          return;
        case 'restore-archive':
          if (note.status !== 'archived') return;
          if (noteId === this.currentNoteId) {
            await this.toggleArchiveNote(noteId, true);
            return;
          }
          await restoreArchivedNote(noteId);
          await this.loadFolders();
          await this.loadActiveList();
          return;
        case 'restore-delete':
          if (note.status !== 'deleted') return;
          await restoreDeletedNote(noteId, note.revision ?? undefined);
          await this.loadFolders();
          await this.loadActiveList();
          return;
        case 'move':
          if (note.status === 'deleted' || value === undefined) return;
          const moved = await moveNoteInvoke(noteId, value);
          if (noteId === this.currentNoteId) this.currentNoteRevision = moved.revision ?? undefined;
          await this.loadFolders();
          await this.loadActiveList();
          return;
        case 'tag-toggle': {
          if (note.status === 'deleted' || !value) return;
          const hasTag = note.tags.includes(value);
          if (noteId === this.currentNoteId) {
            await this.updateTags(noteId, hasTag ? [] : [value], hasTag ? [value] : []);
          } else {
            await editNote(noteId, {
              add_tags: hasTag ? [] : [value],
              rm_tags: hasTag ? [value] : [],
              expected_revision: note.revision ?? undefined,
            });
          }
          await this.refreshTagMetadata(true);
          await this.loadActiveList();
          return;
        }
        default:
          return;
      }
    } catch (error) {
      this.dispatch('error', {
        detail: isJinErrorDto(error) ? error : toSyntheticErrorDto(error, 'Manage note'),
        prefix: 'app',
        bubbles: true,
      });
    }
  }

  /** Flush only when the menu acts on the mounted document, retaining its caret. */
  private async flushCurrentNoteForContextAction(noteId: string): Promise<boolean> {
    if (noteId !== this.currentNoteId) return true;
    if (this.conflictActive) {
      this.conflictPanelTarget.focus();
      return false;
    }
    await this.editorHandle?.flush();
    await this.noteMutation;
    return noteId === this.currentNoteId && !this.conflictActive;
  }

  /** A small native Jin dialog replaces window.prompt(), which does not work in Tauri. */
  private openContextRenameDialog(note: Parameters<typeof renderNotesList>[2][number]): void {
    let modal: JinModal;
    modal = new JinModal({
      title: 'Rename note',
      ariaLabel: 'Rename note',
      onClose: () => { queueMicrotask(() => modal.destroy()); },
    });
    const form = document.createElement('form');
    form.className = 'note-context-rename-form';
    const label = document.createElement('label');
    label.className = 'form-label';
    label.textContent = 'Name';
    const input = document.createElement('input');
    input.className = 'form-input';
    input.value = note.title;
    input.setAttribute('aria-label', 'Note name');
    label.append(input);
    const error = document.createElement('p');
    error.className = 'form-error';
    error.hidden = true;
    form.append(label, error);
    const footer = document.createDocumentFragment();
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn-secondary';
    cancel.textContent = 'Cancel';
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'btn-primary';
    save.textContent = 'Rename';
    save.addEventListener('click', () => form.requestSubmit());
    footer.append(cancel, save);
    modal.setBody(form);
    modal.setFooter(footer);
    const close = (): void => modal.close();
    cancel.addEventListener('click', close);
    let submitting = false;
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (submitting) return;
      const title = input.value.trim();
      if (!title) {
        error.textContent = 'A note name is required.';
        error.hidden = false;
        input.focus();
        return;
      }
      submitting = true;
      void (async () => {
        try {
          save.disabled = true;
          cancel.disabled = true;
          const updated = await editNote(note.id, { title, expected_revision: note.revision ?? undefined });
          if (note.id === this.currentNoteId) {
            this.currentNoteRevision = updated.revision ?? undefined;
            const activeTitle = this.detailContentTarget.querySelector<HTMLTextAreaElement>('.browse-detail__title');
            if (activeTitle) activeTitle.value = updated.title;
            this.updateCurrentNoteActionLabels(updated.title);
          }
          close();
          await this.loadActiveList();
        } catch (renameError) {
          error.textContent = isJinErrorDto(renameError) ? renameError.message : 'Could not rename the note.';
          error.hidden = false;
          submitting = false;
          save.disabled = false;
          cancel.disabled = false;
        }
      })();
    });
    modal.open();
    queueMicrotask(() => { input.focus(); input.select(); });
  }

  private async toggleArchiveNote(noteId: string, archived: boolean): Promise<void> {
    if (this.conflictActive || noteId !== this.currentNoteId) return;
    try {
      await this.editorHandle?.flush();
      await this.noteMutation;
      if (noteId !== this.currentNoteId || this.conflictActive) return;
      const updated = archived ? await restoreArchivedNote(noteId) : await archiveNote(noteId);
      this.currentNoteRevision = updated.revision ?? undefined;
      await this.loadFolders();
      if ((archived && this.showingArchive) || (!archived && !this.showingArchive)) {
        this.showList();
      } else {
        await this.loadDetail(noteId);
      }
      await this.loadActiveList();
    } catch (error) {
      this.dispatch('error', { detail: isJinErrorDto(error) ? error : toSyntheticErrorDto(error, 'Update note archive'), prefix: 'app', bubbles: true });
    }
  }

  /** Confirmed soft-delete. The tombstone preserves dangling links during rebuild. */
  private async confirmDeleteCurrentNote(): Promise<void> {
    const noteId = this.pendingDeleteNoteId;
    if (noteId && noteId !== this.currentNoteId) {
      try {
        await deleteNote(noteId);
        await this.loadFolders();
        await this.loadActiveList();
      } catch (error) {
        this.dispatch('error', {
          detail: isJinErrorDto(error) ? error : toSyntheticErrorDto(error, 'Delete note'),
          prefix: 'app',
          bubbles: true,
        });
        throw error;
      }
      return;
    }
    if (!noteId || this.conflictActive || noteId !== this.currentNoteId) return;
    try {
      await this.editorHandle?.flush();
      await this.noteMutation;
      if (this.conflictActive || noteId !== this.currentNoteId) return;
      await deleteNote(noteId);
      this.editorHandle?.destroy();
      this.editorHandle = null;
      this.currentNoteId = null;
      this.currentNoteRevision = undefined;
      this.detailContentTarget.replaceChildren();
      this.detailPanelTarget.classList.add('hidden');
      this.element.classList.remove('detail-open');
      this.updateLibraryLayout();
      await this.loadFolders();
      await this.loadActiveList();
    } catch (error) {
      this.dispatch('error', {
        detail: isJinErrorDto(error) ? error : toSyntheticErrorDto(error, 'Delete note'),
        prefix: 'app',
        bubbles: true,
      });
      throw error;
    }
  }

  private async restoreDeletedNoteFromTrash(noteId: string, currentRevision?: number | null): Promise<void> {
    try {
      const current = await getNoteById(noteId);
      if (current.id !== noteId || current.status !== 'deleted') return;
      const expectedRevision = current.revision ?? currentRevision ?? undefined;
      const restored = await restoreDeletedNote(noteId, expectedRevision);
      this.showingDeleted = false;
      this.showingArchive = restored.status === 'archived';
      this.updateScopeTitle();
      this.renderCollections();
      await this.loadFolders();
      await this.loadActiveList();
    } catch (error) {
      this.dispatch('error', {
        detail: isJinErrorDto(error) ? error : toSyntheticErrorDto(error, 'Restore deleted note'),
        prefix: 'app',
        bubbles: true,
      });
    }
  }

  private openLinkDialog(sourceId: string, targetId: string): void {
    this.dispatch('open-link', {
      detail: { sourceId, targetId, context: 'note-connect' },
      prefix: 'jin',
      bubbles: true,
    });
  }

  private get viewElements(): NotesViewElements {
    return {
      listPanel: this.listPanelTarget,
      list: this.listTarget,
      emptyState: this.emptyStateTarget,
      loadingState: this.loadingStateTarget,
      detailPanel: this.detailPanelTarget,
      detailLoadingState: this.detailLoadingStateTarget,
      detailNotFoundState: this.detailNotFoundStateTarget,
      detailContent: this.detailContentTarget,
      // item 1: header action cluster (icon-only attach/link buttons)
      detailActions: this.detailActionsTarget,
    };
  }

  /** Reflect the selected real folder or collection without changing search feedback. */
  private updateScopeTitle(): void {
    if (this.searchInputTarget.value.trim()) {
      this.scopeTitleTarget.textContent = 'Search results';
      return;
    }
    if (this.currentCollectionId) {
      const collection = this.collections.find((candidate) => candidate.id === this.currentCollectionId);
      this.scopeTitleTarget.textContent = collection?.name ?? 'All Notes';
      return;
    }
    if (this.showingArchive) {
      this.scopeTitleTarget.textContent = 'Archive';
      return;
    }
    if (this.showingDeleted) {
      this.scopeTitleTarget.textContent = 'Recently Deleted';
      return;
    }
    this.scopeTitleTarget.textContent = this.currentFolder || 'All Notes';
  }

  private clearExplorerSearch(): void {
    this.searchInputTarget.value = '';
    if (this.searchTimer !== null) clearTimeout(this.searchTimer);
    this.searchTimer = null;
    this.listRequestId += 1;
  }

  private explorerScopeKey(): string {
    return `${this.currentCollectionId ?? ''}\u0000${this.currentFolder ?? '<all>'}\u0000${this.searchInputTarget.value.trim()}\u0000${this.explorerView}`;
  }

  showListView(): void { this.setExplorerView('list'); }
  showCardsView(): void { this.setExplorerView('cards'); }

  private readonly onExplorerViewChanged = (event: Event): void => {
    const view = (event as CustomEvent<NotesExplorerView>).detail;
    if (view !== 'list' && view !== 'cards') return;
    if (view === this.explorerView) return;
    this.explorerView = view;
    this.applyExplorerView();
  };

  private setExplorerView(view: NotesExplorerView): void {
    if (this.explorerView === view) return;
    this.explorerView = view;
    saveNotesExplorerView(view);
    this.applyExplorerView();
  }

  private applyExplorerView(): void {
    this.listTarget.classList.toggle('notes-explorer__cards', this.explorerView === 'cards');
    this.listViewButtonTarget.setAttribute('aria-pressed', String(this.explorerView === 'list'));
    this.cardsViewButtonTarget.setAttribute('aria-pressed', String(this.explorerView === 'cards'));
    this.listTarget.setAttribute('aria-label', this.explorerView === 'cards' ? 'Notes cards' : 'Notes list');
  }

  private updateLibraryLayout(): void {
    const open = this.element.classList.contains('detail-open');
    const available = Boolean(this.libraryMedia?.matches) && document.documentElement.dataset.textScale !== 'accessibility';
    const split = open && available && !this.libraryCollapsed;
    this.element.classList.toggle('notes-split', split);
    this.listPanelTarget.classList.toggle('hidden', open && !split);
    const toggle = this.element.querySelector<HTMLButtonElement>('[data-notes-library-toggle]');
    if (toggle) toggle.hidden = !available;
    toggle?.setAttribute('aria-expanded', String(split));
    toggle?.setAttribute('aria-label', split ? 'Hide note library' : 'Show note library');
    toggle?.setAttribute('title', split ? 'Hide note library' : 'Show note library');
    if (toggle) {
      const icon = document.createElement('i');
      icon.dataset.lucide = split ? 'panel-left-close' : 'panel-left-open';
      icon.setAttribute('aria-hidden', 'true');
      toggle.replaceChildren(icon);
      initIcons();
    }
  }

  toggleLibrary(): void {
    this.libraryCollapsed = !this.libraryCollapsed;
    this.updateLibraryLayout();
    this.editorHandle?.focus();
  }

  private updateLibrarySelection(): void {
    const open = this.element.classList.contains('detail-open');
    for (const row of this.listTarget.querySelectorAll<HTMLElement>('[data-note-id]')) {
      const selected = open && row.dataset.noteId === this.currentNoteId;
      if (selected) row.setAttribute('aria-current', 'page');
      else row.removeAttribute('aria-current');
    }
  }

  private collapsePaneForCompactNavigation(): void {
    window.dispatchEvent(new CustomEvent('jin:sidebar-selection'));
  }

  manageTags(): void {
    void openTagManager(() => { void this.refreshTagMetadata(true); });
  }

  private async refreshTagMetadata(refreshList: boolean): Promise<void> {
    try {
      const tags = await Promise.resolve().then(() => listTags());
      this.noteTagNames = Object.fromEntries(tags.map(tag => [tag.slug, tag.name]));
      this.noteTagColors = Object.fromEntries(tags.map(tag => [tag.slug, tag.color]));
      this.noteContextTags = tags.map(tag => ({ slug: tag.slug, name: tag.name, color: tag.color }));
      for (const chip of this.element.querySelectorAll<HTMLElement>('.note-detail__tag-chip[data-tag-slug]')) {
        const slug = chip.dataset.tagSlug ?? '';
        chip.textContent = `#${this.noteTagNames[slug] ?? slug}`;
        chip.setAttribute('aria-label', `Rename tag ${this.noteTagNames[slug] ?? slug}`);
        chip.dataset.color = this.noteTagColors[slug] ?? 'accent';
        if (/^#[\da-f]{6}$/i.test(chip.dataset.color)) chip.style.setProperty('--tag-color', chip.dataset.color);
        else chip.style.removeProperty('--tag-color');
      }
      if (refreshList) await this.loadActiveList();
    } catch {
      // Keep rendering canonical membership strings when metadata is unavailable.
    }
  }

  /** All folders stay available to the menu, including collapsed nested folders. */
  private contextMenuFolders(): Array<{ path: string; name: string }> {
    const folders: Array<{ path: string; name: string }> = [];
    const visit = (nodes: TreeNode[]): void => {
      for (const node of nodes) {
        if (node.path) folders.push({ path: node.path, name: node.path });
        visit(node.children);
      }
    };
    visit(this.cachedTree);
    return folders;
  }

  private get viewTemplates(): NotesTemplates {
    const noteRowEl = document.getElementById('tmpl-note-row') as HTMLTemplateElement | null;
    const backlinkRowEl = document.getElementById(
      'tmpl-backlink-row'
    ) as HTMLTemplateElement | null;
    const folderRowEl = document.getElementById('tmpl-folder-row') as HTMLTemplateElement | null;
    if (!noteRowEl || !backlinkRowEl || !folderRowEl) {
      throw new Error(
        '[NotesController] required <template> elements not found. ' +
          'Ensure #tmpl-note-row, #tmpl-backlink-row, and #tmpl-folder-row are present in the document.'
      );
    }
    return { noteRow: noteRowEl, backlinkRow: backlinkRowEl, folderRow: folderRowEl };
  }
}
