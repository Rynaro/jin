/**
 * Stable presentation contracts for shared Jin UI. These are intentionally
 * data rather than another component layer: stylesheet owners can keep their
 * domain geometry while tests protect the common responsive and motion rules.
 */
export const adaptiveWorkspaceContracts = {
  shell: {
    modes: ['compact', 'medium', 'expanded'],
    compact: 'drawer navigation and one primary pane',
    medium: 'compact direct route rail, one primary pane, and an optional overlay inspector',
    expanded: 'persistent navigation with an optional supporting pane',
  },
  controls: {
    states: ['default', 'hover', 'active', 'focus-visible', 'disabled'],
    coarsePointerTarget: 'var(--coarse-hit-target)',
    focus: 'var(--workspace-focus-ring)',
  },
  components: {
    routeHeader: { selector: '.jin-route-header', owner: 'styles/components.css', states: ['default', 'compact'], token: '--route-header-block' },
    toolbar: { selector: '.jin-toolbar-strip', owner: 'styles/components.css', states: ['default', 'overflow', 'focus-visible'], token: '--toolbar-height' },
    actionGroup: { selector: '.jin-action-group', owner: 'styles/components.css', states: ['default', 'wrap'], token: '--space-1' },
    button: { selector: '.jin-control', owner: 'styles/components.css', states: ['default', 'hover', 'active', 'focus-visible', 'disabled'], token: '--control-surface' },
    iconButton: { selector: '.jin-control--icon', owner: 'styles/components.css', states: ['default', 'hover', 'active', 'focus-visible', 'disabled'], token: '--control-surface' },
    field: { selector: '.form-input', owner: 'styles/forms.css', states: ['default', 'focus-visible', 'disabled', 'error'], token: '--control-edge' },
    fieldGroup: { selector: '.jin-field-group', owner: 'styles/components.css', states: ['default', 'hint', 'error'], token: '--field-group-gap' },
    temporalEditor: { selector: '.calendar-dialog', owner: 'styles/calendar.css', states: ['default', 'closed', 'open', 'validation'], token: '--dialog-paper' },
    segmented: { selector: '.jin-segmented-control__item', owner: 'styles/components.css', states: ['default', 'hover', 'active', 'focus-visible', 'disabled', 'selected'], token: '--control-track' },
    row: { selector: '.jin-list-row', owner: 'styles/components.css', states: ['default', 'hover', 'focus-visible', 'selected'], token: '--workspace-row-selected' },
    badge: { selector: '.jin-badge', owner: 'styles/components.css', states: ['default', 'informational'], token: '--control-track' },
    status: { selector: '.jin-status-message', owner: 'styles/components.css', states: ['default', 'pending', 'success', 'error', 'paused'], token: '--feedback-muted-text' },
    callout: { selector: '.jin-callout', owner: 'styles/components.css', states: ['default', 'success', 'warning', 'danger'], token: '--callout-info-wash' },
    emptyState: { selector: '.jin-empty-state', owner: 'styles/components.css', states: ['default', 'actionable'], token: '--workspace-canvas' },
    disclosureMenu: { selector: '.jin-disclosure-menu', owner: 'styles/components.css', states: ['default', 'open', 'focus-visible'], token: '--popover-paper' },
    popover: { selector: '.jin-popover', owner: 'styles/components.css', states: ['default', 'open', 'focus-visible'], token: '--popover-elevation' },
    dialog: { selector: 'dialog', owner: 'styles/forms.css', states: ['default', 'open', 'focus-visible'], token: '--dialog-paper' },
    navigation: { selector: '.jin-navigation-row', owner: 'styles/navigation.css', states: ['default', 'hover', 'focus-visible', 'current'], token: '--workspace-row-selected' },
  },
  motion: {
    allowed: ['orientation', 'feedback', 'continuity'],
    enter: 'var(--workspace-enter-transition)',
    exit: 'var(--workspace-exit-transition)',
    reduced: 'none',
    bindings: ['prefers-reduced-motion', 'data-reduce-motion'],
    transitions: {
      drawer: {
        owner: 'styles/sidebar.css',
        closed: ".jin-shell[data-nav-presentation='drawer'] > .jin-sidebar",
        open: ".jin-shell[data-nav-presentation='drawer'][data-nav-visible='true'] > .jin-sidebar",
        enter: '--workspace-enter-transition',
        exit: '--workspace-exit-transition',
      },
      taskInspector: {
        owner: 'styles/browse.css',
        closed: '.tasks-detail-pane',
        open: '.tasks-main--detail-open .tasks-detail-pane',
        enter: '--workspace-enter-transition',
        exit: '--workspace-exit-transition',
      },
    },
    keyboard: {
      drawer: {
        controller: 'controllers/sidebar_controller.ts',
        trigger: '.jin-navigation-reveal',
        dismiss: ['Escape', 'backdrop'],
        focusReturn: 'returnFocus',
      },
      taskInspector: {
        closeControl: '.tasks-detail-pane__close-btn',
        focus: 'focus-visible',
      },
    },
  },
  surfaces: {
    tasks: 'list stays primary and detail overlays below expanded space',
    notes: 'search and creation controls reflow without hiding labels',
    calendar: 'intrinsic grid may scroll within its own focusable scroller',
    today: 'supporting work moves beneath the agenda on compact space',
  },
  feedback: {
    local: 'Use inline status for a current mutation and a callout when recovery needs nearby explanation.',
    global: 'Use a transient message only when the initiating surface is no longer visible.',
    destructive: 'Keep destructive actions separate, named, and confirmed by their consequence.',
  },
  navigation: {
    medium: 'Today, Tasks, Notes, Calendar, Capture, and Find remain direct controls',
    compact: 'fixed five-action bar exposes Today, Tasks, Capture, Notes, and Calendar while a focus-managed drawer retains utilities and contextual navigation',
  },
} as const;
