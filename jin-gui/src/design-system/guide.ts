import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import '../styles/main.css';
import '../styles/design-system.css';
import { components, references } from './catalogue';
import { mountTokenReference } from './token-reference';
import { NOTES_CONTENT_SPECIMEN, NOTES_CONTENT_SYNTAX, NOTES_CONTENT_VERSION, applyNotesContentContract } from './notes-content';
import { renderMarkdownFragment } from '../lib/notes/markdown';
import { Application } from '@hotwired/stimulus';
import CalendarController from '../controllers/calendar_controller';
import TemporalEditorController from '../controllers/temporal_editor_controller';
import { draftFromSlot } from '../lib/events/draft';
import { renderEventComposer } from '../lib/events/composer';
import { initIcons } from '../lib/icons';
import { ConfirmDialog } from '../lib/ui/confirm_dialog';
import type { EventTemporalPreviewDto, EventTemporalPreviewInput } from '../types/dto';
import { calendarTemplate, temporalEditorDialogTemplate } from 'virtual:jin-temporal-editor-template';

type Preference = 'light' | 'dark' | 'auto';

const root = document.querySelector<HTMLElement>('#design-system-root');

if (!root) throw new Error('Jin Design System root was not found.');
const guideRoot = root;

// The published guide has no Tauri bridge. This deliberately small fixture
// makes the composer preview useful offline without pretending to reproduce
// core's IANA/DST resolution policy: its fixed UTC interpretation is only for
// this specimen, while production continues to ask core for the authority.
function utcTemporalPreview(input: EventTemporalPreviewInput): Promise<EventTemporalPreviewDto> {
  const invalid = (field: 'start' | 'end', message: string): EventTemporalPreviewDto => ({
    status: 'invalid_value', schedulable: false, errors: [{ field, code: 'invalid_value', message }],
    start_resolution: null, end_resolution: null, start_utc: null, end_utc: null,
    start_display: input.start, end_display: input.end, start_tzid: input.start_tzid ?? null,
    end_tzid: input.end_tzid ?? null, is_all_day: Boolean(input.is_all_day), floating: Boolean(input.floating),
    elapsed_minutes: null, start_note: null, end_note: null,
  });
  if (input.is_all_day) {
    return Promise.resolve({
      status: 'ok', schedulable: true, errors: [], start_resolution: null, end_resolution: null,
      start_utc: null, end_utc: null, start_display: input.start, end_display: input.end,
      start_tzid: null, end_tzid: null, is_all_day: true, floating: false,
      elapsed_minutes: null, start_note: null, end_note: null,
    });
  }
  const start = new Date(`${input.start}Z`);
  const end = new Date(`${input.end}Z`);
  if (Number.isNaN(start.valueOf())) return Promise.resolve(invalid('start', 'Enter a valid start date and time.'));
  if (Number.isNaN(end.valueOf())) return Promise.resolve(invalid('end', 'Enter a valid end date and time.'));
  const elapsed = Math.round((end.valueOf() - start.valueOf()) / 60_000);
  // The shared draft validator owns local range ordering. Keep this display
  // fixture quiet for invalid edits so it never duplicates that useful error.
  return Promise.resolve({
    status: 'ok', schedulable: true, errors: [], start_resolution: 'exact', end_resolution: 'exact',
    start_utc: start.toISOString(), end_utc: end.toISOString(), start_display: input.start, end_display: input.end,
    start_tzid: 'UTC', end_tzid: 'UTC', is_all_day: false, floating: Boolean(input.floating),
    elapsed_minutes: elapsed, start_note: null, end_note: null,
  });
}

function clean(text: string): string {
  return text.replace(/[<>&]/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[char] ?? char));
}

type ChevronDirection = 'left' | 'right' | 'down' | 'up';

/** Uses the production chevron primitive so the guide cannot drift from Jin. */
function chevron(direction: ChevronDirection, variant: 'input' | 'navigation' | 'disclosure' | 'picker' = 'input'): string {
  return `<span class="jin-chevron jin-chevron--${variant}" data-direction="${direction}" aria-hidden="true"></span>`;
}

function nativeSelectChevron(): string {
  return '<span class="jin-select__chevron jin-chevron jin-chevron--input" data-direction="down" aria-hidden="true"></span>';
}

function noteActionItem(icon: string, label: string, danger = false): string {
  return `<button class="notes-detail__action-menu-item${danger ? ' notes-detail__action-menu-item--danger' : ''}" type="button" role="menuitem" data-demo="status"><i data-lucide="${icon}" aria-hidden="true"></i><span>${label}</span></button>`;
}

function chip(text: string): string {
  return `<span class="ds-chip">${clean(text)}</span>`;
}

function specimen(component: typeof components[number]): string {
  const controls: Record<string, string> = {
    'route-header': '<header class="jin-route-header ds-demo-route"><div class="jin-route-header__identity"><small>Workspace</small><strong class="jin-route-header__title">Weekly planning</strong><span class="jin-route-header__subtitle">Monday · 3 open tasks</span></div><div class="jin-route-header__actions"><button class="jin-control jin-control--primary" type="button" data-demo="status">New task</button></div></header>',
    toolbar: `<div class="jin-toolbar-strip ds-demo-toolbar" role="toolbar" aria-label="Writing tools"><button type="button" class="jin-control jin-control--icon" aria-label="Bold"><b>B</b></button><button type="button" class="jin-control jin-control--icon" aria-label="Italic"><i>I</i></button><button type="button" class="jin-control jin-control--icon" aria-label="List">☷</button><details class="cm-toolbar__more ds-demo-toolbar-more"><summary class="cm-toolbar__more-trigger" aria-label="More writing tools"><span>More</span><i data-lucide="ellipsis-vertical" aria-hidden="true"></i></summary><div class="cm-toolbar__more-panel" role="menu" aria-label="Writing tools actions"><div class="cm-toolbar__group" role="group" aria-label="Text"><button type="button" class="cm-toolbar__btn cm-toolbar__btn--labelled" role="menuitem" data-demo="status"><i data-lucide="heading-2" aria-hidden="true"></i><span class="cm-toolbar__btn-label">Heading 2</span></button><button type="button" class="cm-toolbar__btn cm-toolbar__btn--labelled" role="menuitem" data-demo="status"><i data-lucide="link" aria-hidden="true"></i><span class="cm-toolbar__btn-label">Insert link</span></button></div></div></details></div>`,
    'action-group': '<div class="jin-action-group ds-demo-actions"><button class="jin-control jin-control--primary" type="button" data-demo="status">Save changes</button><button class="jin-control jin-control--secondary" type="button" data-demo="status">Preview</button></div>',
    button: '<div class="ds-demo-actions"><button class="jin-control jin-control--primary" type="button" data-demo="status">Create note</button><button class="jin-control jin-control--secondary" type="button" data-demo="status">View calendar</button><button class="jin-control" type="button" disabled>Unavailable</button></div>',
    'icon-button': '<div class="ds-demo-actions"><button class="jin-control jin-control--icon" type="button" aria-label="Add to calendar" data-demo="status"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg></button><button class="jin-control jin-control--icon" type="button" aria-label="Pin item" aria-pressed="false" data-demo="pressed"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 3 8 4-3 2v4l-2 3-2-3V9L4 7l2-4Z" /></svg></button><button class="jin-control jin-control--icon" type="button" aria-label="Delete item" data-demo="status"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 6h12M8 6V4h4v2m-6 0 1 10h6l1-10" /></svg></button></div>',
    'segmented-control': '<div class="jin-segmented-control" role="group" aria-label="Calendar view"><button class="jin-segmented-control__item" type="button" aria-pressed="true" data-demo="segment">Month</button><button class="jin-segmented-control__item" type="button" aria-pressed="false" data-demo="segment">Week</button><button class="jin-segmented-control__item" type="button" aria-pressed="false" data-demo="segment">Day</button></div>',
    field: '<label class="ds-demo-field">Task title <input class="form-input" type="text" placeholder="Write a clear next step" /><small>A useful title starts with an action.</small></label>',
    'field-group': '<div class="ds-demo-event-range" data-event-composer-specimen></div>',
    'temporal-editor': '<button class="jin-control jin-control--secondary" type="button" data-demo="temporal" aria-haspopup="dialog">Choose date and time</button>',
    checkbox: '<label class="ds-demo-check jin-checkbox"><input type="checkbox" /><span class="jin-checkbox__mark" aria-hidden="true"></span><span>Include completed tasks</span></label>',
    switch: '<div class="ds-demo-switch"><span>Reduce motion</span><label class="jin-switch"><input type="checkbox" role="switch" aria-label="Reduce motion" /><span class="jin-switch__track" aria-hidden="true"></span></label></div>',
    select: `<div class="ds-demo-selects"><label class="ds-demo-field">Native choice <span class="jin-select ds-native-select"><select class="form-input" aria-label="Native calendar"><option>Personal</option><option>Work</option><option>Family</option></select>${nativeSelectChevron()}</span></label><div class="ds-demo-picker" data-demo-picker><span class="ds-demo-field__label">Custom choice</span><button class="jin-select-field__trigger" type="button" data-demo="picker" role="combobox" aria-label="Choose a calendar" aria-controls="ds-calendar-picker" aria-expanded="false" aria-haspopup="listbox"><span class="jin-select-field__value">Personal</span>${chevron('down', 'picker')}</button><div class="jin-select-field__listbox" id="ds-calendar-picker" role="listbox" aria-label="Calendars" hidden><button type="button" class="jin-select-field__option" role="option" aria-selected="true" data-demo="picker-option" data-picker-value="Personal">Personal</button><button type="button" class="jin-select-field__option" role="option" aria-selected="false" data-demo="picker-option" data-picker-value="Work">Work</button><button type="button" class="jin-select-field__option" role="option" aria-selected="false" data-demo="picker-option" data-picker-value="Family">Family</button></div></div></div>`,
    range: '<label class="ds-demo-field">Text size <input class="ds-demo-range" type="range" min="80" max="160" value="100" data-demo="range" /><output>100%</output></label>',
    list: '<ul class="jin-list ds-demo-list"><li><b>Prepare planning notes</b><span>Today · Work</span></li><li><b>Review response</b><span>Tomorrow · Personal</span></li></ul>',
    'selectable-row': '<button class="jin-list-row ds-demo-row" type="button" data-demo="pressed" aria-pressed="false"><span><b>Design review</b><small>Thursday · 10:00</small></span><span class="jin-badge">Work</span></button>',
    badge: '<div class="ds-demo-actions"><span class="jin-badge">• Jin</span><span class="jin-badge">• Work</span><span class="jin-badge">Due today</span></div>',
    'status-message': '<div class="ds-demo-actions"><span class="jin-status-message" data-state="pending">◌ Saving</span><span class="jin-status-message" data-state="success">✓ Saved</span><span class="jin-status-message" data-state="error">! Needs attention</span></div>',
    callout: '<aside class="ds-demo-callout" data-tone="warning"><b>Calendar sync needs attention</b><span>Reconnect Google Calendar to refresh invitations.</span><button type="button" data-demo="status">Review connection</button></aside>',
    'empty-state': '<div class="ds-demo-empty"><span aria-hidden="true">⌁</span><b>No saved views yet</b><p>Save a filter when it helps you return to this work.</p><button class="jin-control jin-control--primary" type="button" data-demo="status">Save current view</button></div>',
    'disclosure-menu': `<details class="notes-detail__action-menu ds-demo-note-actions">
      <summary class="notes-detail__action-menu-trigger" data-note-actions-trigger aria-label="Note actions" aria-haspopup="menu" title="Note actions"><i data-lucide="ellipsis-vertical" aria-hidden="true"></i><span>Actions</span></summary>
      <div class="notes-detail__action-menu-panel" role="menu" aria-label="Note actions">
        <div class="notes-detail__action-menu-group" role="group" aria-label="Organize">${noteActionItem('tag', 'Tags')}</div>
        <div class="notes-detail__action-menu-group" role="group" aria-label="Connect">${noteActionItem('link', 'Attach to event')}${noteActionItem('git-branch', 'Connect note')}</div>
        <div class="notes-detail__action-menu-group" role="group" aria-label="Manage">${noteActionItem('history', 'History')}${noteActionItem('archive', 'Archive')}${noteActionItem('trash-2', 'Delete', true)}</div>
      </div>
    </details>`,
    popover: '<div class="ds-demo-popover"><button class="jin-control jin-control--secondary" type="button" data-demo="popover" aria-expanded="false" aria-haspopup="dialog">Event details</button><div class="jin-popover ds-demo-popover__panel" role="dialog" aria-label="Event details" hidden><b>Weekly planning</b><span>Thursday · 10:00–10:30</span><button type="button" data-demo="status">Open event <i data-lucide="chevron-right" aria-hidden="true"></i></button></div></div>',
    dialog: '<div class="ds-demo-confirmations"><p>Archive keeps the note. Discard removes unsaved edits.</p><div class="ds-demo-actions"><button class="jin-control jin-control--secondary" type="button" data-demo="confirm-archive">Archive note</button><button class="jin-control jin-control--danger" type="button" data-demo="confirm-delete">Discard changes</button></div></div>',
    'list-detail-workspace': '<div class="jin-split-view ds-demo-list-detail"><ul><li aria-current="true">Today</li><li>Tomorrow</li><li>Later</li></ul><div><small>Today</small><b>Three commitments need your attention.</b><button type="button" data-demo="status">Review agenda</button></div></div>',
    'navigation-row': '<div class="ds-demo-settings"><details open><summary aria-label="Settings categories"><span>Settings categories</span>' + chevron('right', 'disclosure') + '</summary><nav aria-label="Settings categories"><button type="button" data-demo="settings-choice">General</button><button type="button" data-demo="settings-choice">Calendar</button><button type="button" data-demo="settings-choice" aria-current="page">Calendar connections</button><button type="button" data-demo="settings-choice">Notifications</button><button type="button" data-demo="settings-choice">Files &amp; backups</button><button type="button" data-demo="settings-choice">Database health</button></nav></details><p>Use medium weight for the trigger, regular weight for choices, and semibold weight for the current page.</p></div>',
  };
  const example = controls[component.id] ?? `<div class="${component.selector.replace(/^\./, '')}">${clean(component.name)}</div>`;
  const markup = ({
    'field-group': '<div class="event-composer__temporal">\n  <label class="event-composer__all-day"><input type="checkbox" /> All day</label>\n  <div class="event-composer__time-row">\n    <label>Start date <input type="date" /></label>\n    <label>Start time <input type="time" /></label>\n  </div>\n  <div class="event-composer__time-row">\n    <label>End date <input type="date" /></label>\n    <label>End time <input type="time" /></label>\n  </div>\n  <p>Offline specimen preview uses UTC.</p>\n</div>',
    'temporal-editor': '<button aria-haspopup="dialog">Choose date and time</button>\n<!-- mounts Jin’s shared #jin-due-date-dialog controller -->',
  } as Record<string, string>)[component.id]
    ?? example.replaceAll(' data-demo="status"', '').replaceAll(' data-demo="pressed"', '').replaceAll(' data-demo="segment"', '').replaceAll(' data-demo="menu"', '').replaceAll(' data-demo="popover"', '').replaceAll(' data-demo="dialog"', '').replaceAll(' data-demo="range"', '');
  return `<div class="ds-component-card__specimen" data-component="${clean(component.id)}"><span class="ds-demo-caption">Live specimen</span><div class="ds-demo-stage">${example}</div></div><details class="ds-code"><summary aria-expanded="false"><code>${clean(component.name)} markup</code><span>View ${chevron('right', 'disclosure')}</span></summary><pre><code>${clean(markup)}</code></pre><button type="button" data-copy aria-label="Copy ${clean(component.name)} markup">Copy</button></details>`;
}

function componentCard(component: typeof components[number]): string {
  const tokens = component.tokens.slice(0, 3).map(chip).join('');
  const states = component.states.slice(0, 4).map(chip).join('');
  return `<article class="ds-component-card" id="component-${component.id}" data-search="${clean([component.name, component.purpose, component.useWhen, component.avoidWhen, ...component.anatomy, ...component.variants, ...component.states].join(' ')).toLowerCase()}">
    <div class="ds-component-card__topline"><span class="ds-component-card__id">${clean(component.id)}</span><a href="#component-${component.id}" aria-label="Link to ${clean(component.name)}">#</a></div>
    <h3>${clean(component.name)}</h3><p>${clean(component.purpose)}</p>${specimen(component)}
    <div class="ds-component-card__facts"><div><span>Use</span><strong>${clean(component.useWhen)}</strong></div><div><span>Avoid</span><strong>${clean(component.avoidWhen)}</strong></div></div>
    <details><summary aria-expanded="false">Implementation details ${chevron('right', 'disclosure')}</summary><dl class="ds-definition-list"><dt>Anatomy</dt><dd>${component.anatomy.map(clean).join(' · ')}</dd><dt>Keyboard</dt><dd>${clean(component.keyboard)}</dd><dt>Responsive</dt><dd>${clean(component.responsive)}</dd><dt>Accessibility</dt><dd>${clean(component.accessibility)}</dd><dt>Tokens</dt><dd class="ds-chip-row">${tokens}</dd><dt>States</dt><dd class="ds-chip-row">${states}</dd><dt>Owner</dt><dd><code>${clean(component.owner)}</code></dd></dl></details>
  </article>`;
}

function referenceRows(): string {
  return references.map(reference => `<tr data-search="${clean([reference.name, reference.lesson, reference.decision, reference.application].join(' ')).toLowerCase()}"><th scope="row"><a href="${clean(reference.url)}" target="_blank" rel="noreferrer">${clean(reference.name)} <span aria-hidden="true">↗</span></a></th><td><span class="ds-decision ds-decision--${reference.decision.toLowerCase()}">${clean(reference.decision)}</span></td><td>${clean(reference.lesson)}</td><td>${clean(reference.application)}</td></tr>`).join('');
}

function notesContentRows(): string {
  return NOTES_CONTENT_SYNTAX.map(([syntax, support]) => `<tr><th scope="row">${clean(syntax)}</th><td>${clean(support)}</td></tr>`).join('');
}

function render(): void {
  guideRoot.innerHTML = `<header class="ds-topbar"><a class="ds-brand" href="#overview"><img src="/jin-logo.png" alt="" /><span>Jin</span><em>Design System</em></a><nav aria-label="Design system"><a href="#foundations" data-section-navigation>Foundations</a><a href="#notes-content" data-section-navigation>Notes content</a><a href="#components" data-section-navigation>Components</a><a href="#patterns" data-section-navigation>Patterns</a><a href="#references" data-section-navigation>Research</a><a href="#governance" data-section-navigation>Governance</a></nav><button class="jin-control jin-control--secondary ds-topbar__button" type="button" data-action="jump-components">Explore components ${chevron('down', 'navigation')}</button></header>
  <main id="main-content" class="ds-main">
    <section class="ds-hero" id="overview" aria-labelledby="ds-title"><div class="ds-hero__copy"><p class="ds-kicker">A living product system</p><h1 id="ds-title">Jin’s <span>Design System.</span></h1><p class="ds-hero__lede">The practical language that keeps Jin calm, clear, and useful across planning, writing, time, and settings.</p><div class="ds-hero__actions"><a class="jin-control jin-control--primary" href="#components">Browse components ${chevron('right', 'navigation')}</a><a class="jin-control jin-control--secondary" href="#foundations">Read the foundations</a></div></div><div class="ds-hero__art" aria-hidden="true"><img src="/jin-landscape.webp" alt="" /><p>Shared decisions.<br>Thoughtful work.</p></div></section>
    <section class="ds-principles" aria-label="Jin principles"><article><span>01</span><h2>Calm hierarchy</h2><p>Make the next useful action easy to find. Let space, type, and a small number of strong controls establish order.</p></article><article><span>02</span><h2>Truthful state</h2><p>Show the actual source, progress, availability, and outcome. Never use visual confidence to imply an unverified result.</p></article><article><span>03</span><h2>Local continuity</h2><p>Keep context near the work that produced it. Previews, menus, and feedback return people to a familiar place.</p></article></section>
    <section class="ds-section ds-foundations" id="foundations" aria-labelledby="foundations-title"><div class="ds-section__intro"><div class="ds-section__heading"><p class="ds-kicker">Design principles</p><h2 id="foundations-title">Foundations</h2></div><p>Jin’s foundations create a steady interface across high-attention planning, low-attention capture, and long-form thinking.</p></div><div class="ds-foundation-grid"><article class="ds-panel ds-color-panel"><span class="ds-panel__eyebrow">Color roles</span><h3>Meaning carries through every appearance.</h3><div class="ds-swatches"><div class="ds-swatch ds-swatch--canvas"><span>Canvas</span><code>--workspace-canvas</code></div><div class="ds-swatch ds-swatch--indigo"><span>Action</span><code>--accent</code></div><div class="ds-swatch ds-swatch--vermilion"><span>Capture</span><code>--capture-vermilion</code></div><div class="ds-swatch ds-swatch--danger"><span>Danger</span><code>--action-danger-fill</code></div></div></article><article class="ds-panel ds-type-panel"><span class="ds-panel__eyebrow">Typography</span><h3>Operational work stays legible. Authored thought may breathe.</h3><p class="ds-type-panel__route">A route title clarifies the place.</p><p class="ds-type-panel__body">System type carries controls, time, and metadata in a steady rhythm.</p><p class="ds-type-panel__note">Notes use a literary voice only for the document itself.</p></article><article class="ds-panel ds-space-panel"><span class="ds-panel__eyebrow">Rhythm</span><h3>Four and eight keep the canvas coherent.</h3><div class="ds-space-scale" aria-label="Spacing scale from 4 to 32 pixels"><span style="--step:1">4</span><span style="--step:2">8</span><span style="--step:3">16</span><span style="--step:4">24</span><span style="--step:5">32</span></div><p>Use the spacing scale to relate controls, rows, and sections without turning the workspace into a grid of boxes.</p></article></div><aside class="ds-chevron-guide" aria-labelledby="chevron-language-title"><div><p class="ds-kicker">Directional language</p><h3 id="chevron-language-title">A chevron tells you where the result will appear.</h3><p>A quiet caret says a named choice or section can open here. A larger arrow moves through space. It never stands in for a switch, checkbox, radio mark, calendar, clock, or generic More menu.</p></div><dl><div><dt>${chevron('down')}</dt><dd><b>Choice</b><span>A custom choice points down while closed and folds up while open.</span></dd></div><div><dt>${chevron('right', 'navigation')}</dt><dd><b>Movement</b><span>Use an 18px right or left chevron when a whole row opens another place.</span></dd></div><div><dt>${chevron('right', 'disclosure')}</dt><dd><b>Disclosure</b><span>A disclosure points right while collapsed and down while its labelled panel is open.</span></dd></div></dl></aside></section>
    <section class="ds-preferences" aria-labelledby="preview-title"><div><p class="ds-kicker">Preview</p><h2 id="preview-title">See the same system under real preferences.</h2></div><div class="ds-preferences__controls"><fieldset><legend>Appearance</legend><div class="jin-segmented-control" role="group" aria-label="Appearance preview"><button class="jin-segmented-control__item" type="button" data-appearance="light" aria-pressed="true">Light</button><button class="jin-segmented-control__item" type="button" data-appearance="dark" aria-pressed="false">Dark</button><button class="jin-segmented-control__item" type="button" data-appearance="auto" aria-pressed="false">Auto</button></div></fieldset><label class="ds-range">Text size <input data-text-size type="range" min="1" max="1.6" step=".1" value="1" /><output data-text-output>100%</output></label><label class="ds-switch"><input type="checkbox" data-contrast /> <span>Increased contrast</span></label><label class="ds-switch"><input type="checkbox" data-motion /> <span>Reduce motion</span></label></div></section><section class="ds-token-section" aria-label="Token reference"><div data-token-reference-host></div></section>
    <section class="ds-section" id="components" aria-labelledby="components-title"><div class="ds-section__intro ds-section__intro--components"><div class="ds-section__heading"><p class="ds-kicker">Live catalog</p><h2 id="components-title">Components</h2><p>Each entry names its purpose, limits, implementation owner, responsive behavior, and accessibility contract.</p></div><label class="ds-search"><span class="visually-hidden">Search components and research</span><span aria-hidden="true">⌕</span><input type="search" placeholder="Search the system" data-search autocomplete="off" /><output data-results aria-live="polite"></output></label></div><div class="ds-live-strip" aria-label="Live component specimens"><button class="jin-control jin-control--primary" type="button">Create note</button><button class="jin-control jin-control--secondary" type="button">View details</button><button class="jin-control jin-control--danger" type="button">Delete</button><span class="jin-status-message" data-state="success">✓ Saved</span><span class="jin-badge">Team calendar</span></div><div class="ds-component-grid" data-component-grid>${components.map(componentCard).join('')}</div><p class="ds-no-results" data-no-results hidden>No entries match that search. Try a component, state, token, or pattern.</p></section>
    <section class="ds-section ds-patterns" id="patterns" aria-labelledby="patterns-title"><div class="ds-section__intro"><div class="ds-section__heading"><p class="ds-kicker">Product patterns</p><h2 id="patterns-title">Shared language, specific work.</h2></div><p>Jin avoids generic dashboard cards. Product geometry stays close to the job, while controls, feedback, and meaning retain a consistent voice.</p></div><div class="ds-pattern-grid"><article class="ds-pattern ds-pattern--today"><span class="ds-pattern__route">Today</span><h3>See time and attention together.</h3><p>One continuous agenda rail keeps events tied to their time. Related focus appears beside the work rather than competing with it.</p><div class="ds-mini-agenda"><span>09:00</span><strong>Design review</strong><small>Now · 35 min left</small></div></article><article class="ds-pattern ds-pattern--notes"><span class="ds-pattern__route">Notes</span><h3>Writing remains the center.</h3><p>Editorial type is reserved for authored content. Document actions group together and return focus predictably.</p><blockquote>“A useful note leaves room for the next thought.”</blockquote></article><article class="ds-pattern ds-pattern--events"><span class="ds-pattern__route">Calendar & notifications</span><h3>State is local and recoverable.</h3><p>Event source, time zone, response, and recovery actions live where a decision is made.</p><div class="ds-mini-response"><b>Project review</b><span>Thu · 10:00</span><button class="jin-control jin-control--secondary" type="button">Respond</button></div></article></div></section>
    <section class="ds-section ds-research" id="references" aria-labelledby="research-title"><div class="ds-section__intro"><div class="ds-section__heading"><p class="ds-kicker">Research</p><h2 id="research-title">Learn broadly. Borrow deliberately.</h2></div><p>The system studies established work without losing Jin’s character. Each source has a specific decision and application.</p></div><div class="ds-table-wrap" tabindex="0"><table><thead><tr><th>System</th><th>Decision</th><th>Useful principle</th><th>How Jin applies it</th></tr></thead><tbody data-reference-body>${referenceRows()}</tbody></table></div></section>
    <section class="ds-governance" id="governance" aria-labelledby="governance-title"><div><p class="ds-kicker">Governance</p><h2 id="governance-title">A system is a promise to future work.</h2><p>Start with a real task, select a semantic role, use the existing primitive, and protect its behavior with a focused test. Promote a new rule only after it works across more than one surface.</p></div><ol><li><b>Observe</b><span>Check the current product surface and the relevant adaptive seam.</span></li><li><b>Use</b><span>Prefer a token and component contract already owned in Jin.</span></li><li><b>Prove</b><span>Test keyboard, preference, responsive, and truthful-state behavior.</span></li><li><b>Record</b><span>Update the component contract and guide when a rule becomes shared.</span></li></ol></section>
  </main><footer class="ds-footer"><a class="ds-brand" href="#overview"><img src="/jin-logo.png" alt="" /><span>Jin</span></a><p>Living interface guidance for the work that matters.</p><a href="#overview">Back to top ↑</a></footer>`;
}

function selectAll<T extends Element>(selector: string): T[] { return Array.from(guideRoot.querySelectorAll<T>(selector)); }

function setAppearance(preference: Preference): void {
  document.documentElement.dataset.appearance = preference;
  selectAll<HTMLButtonElement>('[data-appearance]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.appearance === preference));
  });
}

function setTextScale(value: string): void {
  document.documentElement.style.setProperty('--dynamic-type-scale', value);
  document.documentElement.dataset.textScale = Number(value) >= 1.25 ? 'accessibility' : 'standard';
  const output = guideRoot.querySelector<HTMLOutputElement>('[data-text-output]');
  if (output) output.value = `${Math.round(Number(value) * 100)}%`;
}

function filter(query: string): void {
  const value = query.trim().toLowerCase();
  const candidates = selectAll<HTMLElement>('.ds-component-card, .ds-research tbody tr');
  let count = 0;
  candidates.forEach(element => {
    const match = !value || (element.dataset.search ?? '').includes(value);
    element.hidden = !match;
    if (match) count += 1;
  });
  const output = guideRoot.querySelector<HTMLOutputElement>('[data-results]');
  const empty = guideRoot.querySelector<HTMLElement>('[data-no-results]');
  if (output) output.value = value ? `${count} match${count === 1 ? '' : 'es'}` : '';
  if (empty) empty.hidden = count > 0;
}

render();
const notesContentSection = document.createElement('section');
notesContentSection.className = 'ds-section ds-notes-content';
notesContentSection.id = 'notes-content';
notesContentSection.setAttribute('aria-labelledby', 'notes-content-title');
notesContentSection.innerHTML = `<div class="ds-section__intro"><div class="ds-section__heading"><p class="ds-kicker">Authored content</p><h2 id="notes-content-title">Notes Content <span>v${NOTES_CONTENT_VERSION}</span></h2></div><p>Notes content has its own rendering contract across editor, reader, history, and Jin versions.</p></div><div class="ds-notes-content__layout"><article><p class="ds-notes-content__mode">Production Markdown specimen · Read · Serif · Comfortable</p><div class="ds-notes-content__specimen" data-notes-content-specimen></div></article><aside><h3>Compatibility promise</h3><p>Markdown bytes are never migrated for a visual revision. This reference shows Read with the default Serif and Comfortable preferences. Edit and History use the same content contract with the chosen app typeface. History stays within its dialog measure. The sanitizer remains the only parser boundary. Breaking presentation or syntax decisions need a new version and visual review.</p><h3>Syntax profile</h3><div class="ds-table-wrap" tabindex="0"><table><thead><tr><th>Syntax</th><th>Support</th></tr></thead><tbody>${notesContentRows()}</tbody></table></div></aside></div>`;
guideRoot.querySelector('.ds-preferences')?.before(notesContentSection);
const notesContentSpecimen = notesContentSection.querySelector<HTMLElement>('[data-notes-content-specimen]');
if (notesContentSpecimen) {
  applyNotesContentContract(notesContentSpecimen, 'read');
  notesContentSpecimen.replaceChildren(renderMarkdownFragment(NOTES_CONTENT_SPECIMEN));
  const source = document.createElement('details');
  source.className = 'ds-notes-content__source';
  source.innerHTML = `<summary>View Markdown source</summary><pre><code>${clean(NOTES_CONTENT_SPECIMEN)}</code></pre>`;
  notesContentSpecimen.after(source);
}
initIcons(guideRoot);
const tokenReferenceHost = guideRoot.querySelector<HTMLElement>('[data-token-reference-host]');
if (tokenReferenceHost) mountTokenReference(tokenReferenceHost);

function mountTemporalSpecimens(): void {
  const source = new DOMParser().parseFromString(`${calendarTemplate}${temporalEditorDialogTemplate}`, 'text/html');
  const template = source.querySelector<HTMLTemplateElement>('#tmpl-calendar');
  const dialogSource = source.querySelector<HTMLDialogElement>('#jin-due-date-dialog');
  if (!template || !dialogSource) return;
  const calendarTemplateElement = template.cloneNode(true) as HTMLTemplateElement;
  calendarTemplateElement.id = 'tmpl-calendar';
  document.body.appendChild(calendarTemplateElement);
  const dialog = dialogSource.cloneNode(true) as HTMLDialogElement;
  dialog.id = 'ds-temporal-editor-dialog';
  dialog.querySelector<HTMLElement>('[data-capture-target]')?.removeAttribute('data-capture-target');
  document.body.appendChild(dialog);
  const app = Application.start(dialog);
  app.register('calendar', CalendarController);
  app.register('temporal-editor', TemporalEditorController);
  let committedDue: string | null = '2026-12-23T09:00:00';
  selectAll<HTMLButtonElement>('[data-demo="temporal"]').forEach(trigger => {
    trigger.addEventListener('click', () => {
      const editor = app.getControllerForElementAndIdentifier(dialog, 'temporal-editor') as TemporalEditorController | null;
      editor?.open({ initialDue: committedDue, restoreFocusTo: trigger, onCommit: result => {
        committedDue = result.kind === 'set' ? result.due : null;
        trigger.textContent = result.kind === 'set' ? `Due ${result.date}${result.time ? ` at ${result.time}` : ''}` : 'Choose date and time';
      } });
    });
  });
  selectAll<HTMLElement>('[data-event-composer-specimen]').forEach(host => {
    const draft = draftFromSlot({ date: '2026-09-23', timezone: 'UTC' });
    draft.title = 'Project review';
    const view = renderEventComposer({
      draft,
      locale: 'en',
      temporalPreview: utcTemporalPreview,
      timezoneConfig: async () => ({ display_tz: 'UTC', comparison_tzs: [] }),
      onSave: () => undefined,
    });
    const body = view.root.querySelector<HTMLElement>('.event-composer__body');
    const temporal = view.root.querySelector<HTMLElement>('.event-composer__temporal');
    const errors = view.root.querySelector<HTMLElement>('.event-composer__errors');
    if (!body || !temporal || !errors) return;
    [...body.children].filter(element => element !== temporal).forEach(element => (element as HTMLElement).hidden = true);
    errors.hidden = false;
    temporal.appendChild(errors);
    const zone = temporal.querySelector<HTMLElement>('.event-composer__zone');
    if (zone) {
      zone.replaceWith(Object.assign(document.createElement('p'), {
        className: 'event-composer__temporal-note text-footnote',
        textContent: 'Offline specimen preview uses UTC. Production resolves the selected IANA time zone.',
      }));
    }
    view.root.querySelectorAll<HTMLDetailsElement>('.event-composer__section').forEach(section => {
      if (section.querySelector('.event-composer__section-title')?.textContent?.trim() === 'Repeat') section.hidden = true;
    });
    view.root.querySelectorAll<HTMLElement>(':scope > :not(.event-composer__body)').forEach(element => element.hidden = true);
    temporal.addEventListener('input', () => view.showValidation());
    temporal.addEventListener('change', () => view.showValidation());
    host.replaceChildren(view.root);
  });
}
mountTemporalSpecimens();

function showGuideFeedback(trigger: HTMLElement, message: string): void {
  const specimen = trigger.closest<HTMLElement>('.ds-component-card__specimen');
  const note = document.createElement('span');
  note.className = 'ds-demo-feedback';
  note.textContent = message;
  specimen?.append(note);
  window.setTimeout(() => note.remove(), 1800);
}

function openGuideConfirmation(trigger: HTMLButtonElement, kind: 'archive' | 'delete'): void {
  const archive = kind === 'archive';
  let dialog: ConfirmDialog | null = null;
  dialog = new ConfirmDialog({
    title: archive ? 'Archive this note?' : 'Discard unsaved changes?',
    ariaLabel: archive ? 'Archive this note confirmation' : 'Discard unsaved changes confirmation',
    message: archive
      ? 'You can find this note in Archive.'
      : 'The edits in this note will be lost and cannot be recovered.',
    cancelLabel: archive ? 'Keep note' : 'Keep editing',
    confirmLabel: archive ? 'Archive note' : 'Discard changes',
    variant: archive ? 'default' : 'danger',
    icon: archive ? 'archive' : 'alert-triangle',
    closeOnBackdrop: archive,
    closeOnEscape: true,
    className: 'ds-guide-confirmation',
    onConfirm: () => showGuideFeedback(trigger, archive ? '✓ Note archived' : '✓ Changes discarded'),
    onClose: () => window.queueMicrotask(() => dialog?.destroy()),
  });
  trigger.focus({ preventScroll: true });
  dialog.open();
}

selectAll<HTMLDetailsElement>('details').forEach(details => {
  details.addEventListener('toggle', () => details.querySelector('summary')?.setAttribute('aria-expanded', String(details.open)));
});
selectAll<HTMLElement>('.ds-demo-toolbar[role="toolbar"]').forEach(toolbar => {
  const tools = Array.from(toolbar.querySelectorAll<HTMLElement>(':scope > button, :scope > details > summary'));
  tools.forEach((tool, index) => { tool.tabIndex = index === 0 ? 0 : -1; });
  toolbar.addEventListener('keydown', event => {
    const current = document.activeElement as HTMLElement | null;
    if (!current) return;
    const index = tools.indexOf(current);
    if (index < 0) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tools.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : tools.length - 1)) % tools.length;
      tools.forEach((tool, toolIndex) => { tool.tabIndex = toolIndex === next ? 0 : -1; });
      tools[next]?.focus();
    }
    if (event.key === 'ArrowDown' && current.matches('.cm-toolbar__more-trigger')) {
      event.preventDefault();
      const more = current.closest<HTMLDetailsElement>('.cm-toolbar__more');
      if (more) {
        more.open = true;
        more.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
      }
    }
  });
});
function moveToHash(hash: string): void {
  if (!hash.startsWith('#')) return;
  requestAnimationFrame(() => {
    document.querySelector(hash)?.scrollIntoView({ behavior: 'auto', block: 'start' });
    requestAnimationFrame(syncSectionNavigation);
  });
}
const mobileJump = document.createElement('label');
mobileJump.className = 'ds-mobile-jump';
mobileJump.innerHTML = `<span>Jump to</span><span class="jin-select ds-native-select"><select aria-label="Jump to section"><option value="#overview">Overview</option><option value="#foundations">Foundations</option><option value="#notes-content">Notes content</option><option value="#components">Components</option><option value="#patterns">Patterns</option><option value="#references">Research</option><option value="#governance">Governance</option></select>${nativeSelectChevron()}</span>`;
guideRoot.querySelector('.ds-main')?.before(mobileJump);
const guideSections = ['overview', 'foundations', 'notes-content', 'components', 'patterns', 'references', 'governance']
  .map(id => document.getElementById(id))
  .filter((section): section is HTMLElement => section instanceof HTMLElement);
const sectionJump = mobileJump.querySelector<HTMLSelectElement>('select');
function guideChromeEnd(): number {
  return [...document.querySelectorAll<HTMLElement>('.ds-topbar, .ds-mobile-jump')]
    .filter(element => getComputedStyle(element).display !== 'none')
    .reduce((end, element) => Math.max(end, element.getBoundingClientRect().bottom), 0);
}
function syncGuideChrome(): void {
  const topbar = document.querySelector<HTMLElement>('.ds-topbar');
  if (topbar) document.documentElement.style.setProperty('--ds-topbar-height', `${Math.ceil(topbar.getBoundingClientRect().height)}px`);
  document.documentElement.style.setProperty('--ds-section-offset', `${Math.ceil(guideChromeEnd())}px`);
}
function activeGuideSection(): string | null {
  const documentScroller = document.scrollingElement;
  if (documentScroller && documentScroller.scrollTop + documentScroller.clientHeight >= documentScroller.scrollHeight - 1) {
    return guideSections.at(-1)?.id ?? null;
  }
  const anchorLine = guideChromeEnd() + Math.min(48, Math.max(16, window.innerWidth * .08));
  return guideSections.filter(section => section.getBoundingClientRect().top <= anchorLine + 1).at(-1)?.id
    ?? guideSections[0]?.id
    ?? null;
}
let activeSectionId: string | null = null;
function setActiveSectionNavigation(active: string | null): void {
  if (!active || active === activeSectionId) return;
  activeSectionId = active;
  if (sectionJump) sectionJump.value = `#${active}`;
  selectAll<HTMLAnchorElement>('[data-section-navigation]').forEach(link => {
    if (link.hash === `#${active}`) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  });
}
function syncSectionNavigation(): void {
  syncGuideChrome();
  setActiveSectionNavigation(activeGuideSection());
}
let navigationSyncScheduled = false;
function scheduleSectionNavigationSync(): void {
  if (navigationSyncScheduled) return;
  navigationSyncScheduled = true;
  requestAnimationFrame(() => {
    navigationSyncScheduled = false;
    syncSectionNavigation();
  });
}
const chromeResizeObserver = new ResizeObserver(scheduleSectionNavigationSync);
document.querySelectorAll<HTMLElement>('.ds-topbar, .ds-mobile-jump').forEach(element => chromeResizeObserver.observe(element));
window.addEventListener('scroll', scheduleSectionNavigationSync, { passive: true });
window.addEventListener('scrollend', syncSectionNavigation);
syncSectionNavigation();
moveToHash(location.hash);
sectionJump?.addEventListener('change', event => {
  const target = event.target as HTMLSelectElement;
  history.replaceState(null, '', target.value);
  moveToHash(target.value);
});
guideRoot.addEventListener('click', event => {
  const target = event.target as HTMLElement;
  const anchor = target.closest<HTMLAnchorElement>('a[href^="#"]');
  if (anchor) {
    event.preventDefault();
    history.pushState(null, '', anchor.hash);
    moveToHash(anchor.hash);
  }
  const appearance = target.closest<HTMLButtonElement>('[data-appearance]');
  if (appearance?.dataset.appearance) setAppearance(appearance.dataset.appearance as Preference);
  if (target.closest('[data-action="jump-components"]')) moveToHash('#components');
  const demo = target.closest<HTMLElement>('[data-demo]');
  if (demo) {
    const action = demo.dataset.demo;
    if (action === 'status') {
      const specimen = demo.closest<HTMLElement>('.ds-component-card__specimen');
      const note = document.createElement('span');
      note.className = 'ds-demo-feedback';
      note.textContent = '✓ Action complete';
      specimen?.append(note);
      window.setTimeout(() => note.remove(), 1800);
    }
    if (action === 'segment') demo.parentElement?.querySelectorAll<HTMLButtonElement>('[data-demo="segment"]').forEach(button => button.setAttribute('aria-pressed', String(button === demo)));
    if (action === 'pressed') demo.setAttribute('aria-pressed', String(demo.getAttribute('aria-pressed') !== 'true'));
    if (action === 'settings-choice') demo.parentElement?.querySelectorAll<HTMLButtonElement>('[data-demo="settings-choice"]').forEach(button => {
      if (button === demo) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    if (action === 'menu') { const menu = demo.parentElement?.querySelector<HTMLElement>('.ds-demo-menu'); if (menu) { menu.hidden = !menu.hidden; demo.setAttribute('aria-expanded', String(!menu.hidden)); if (!menu.hidden) menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus(); } }
    if (action === 'picker') togglePicker(demo as HTMLButtonElement);
    if (action === 'picker-option') choosePickerOption(demo as HTMLButtonElement);
    if (action === 'popover') { const panel = demo.parentElement?.querySelector<HTMLElement>('[role="dialog"]'); if (panel) { panel.hidden = !panel.hidden; demo.setAttribute('aria-expanded', String(!panel.hidden)); if (!panel.hidden) panel.querySelector<HTMLElement>('button')?.focus(); } }
    if (action === 'confirm-archive' || action === 'confirm-delete') openGuideConfirmation(demo as HTMLButtonElement, action === 'confirm-archive' ? 'archive' : 'delete');
  }
  const copy = target.closest<HTMLButtonElement>('[data-copy]');
  const markup = copy?.closest('.ds-code')?.querySelector('pre code')?.textContent;
  if (copy && markup) {
    void navigator.clipboard?.writeText(markup)
      .then(() => { copy.textContent = 'Copied'; })
      .catch(() => { copy.textContent = 'Copy failed'; })
      .finally(() => { window.setTimeout(() => { copy.textContent = 'Copy'; }, 1200); });
  }
});
guideRoot.addEventListener('click', event => {
  const item = (event.target as HTMLElement).closest<HTMLElement>('[role="menuitem"]');
  const menu = item?.closest<HTMLElement>('[role="menu"]');
  if (!item || !menu) return;
  const noteActions = menu.closest<HTMLDetailsElement>('.ds-demo-note-actions');
  if (noteActions) {
    noteActions.open = false;
    const trigger = noteActions.querySelector<HTMLElement>('[data-note-actions-trigger]');
    trigger?.setAttribute('aria-expanded', 'false');
    trigger?.focus();
    return;
  }
  const toolbarMore = menu.closest<HTMLDetailsElement>('.cm-toolbar__more');
  if (toolbarMore) {
    toolbarMore.open = false;
    toolbarMore.querySelector<HTMLElement>('summary')?.focus();
    return;
  }
  menu.hidden = true;
  const trigger = menu.parentElement?.querySelector<HTMLButtonElement>('[data-demo="menu"]');
  trigger?.setAttribute('aria-expanded', 'false');
  trigger?.focus();
});
function pickerPanel(trigger: HTMLButtonElement): HTMLElement | null {
  const id = trigger.getAttribute('aria-controls');
  return id ? document.getElementById(id) : null;
}
function togglePicker(trigger: HTMLButtonElement, open = trigger.getAttribute('aria-expanded') !== 'true'): void {
  const panel = pickerPanel(trigger);
  if (!panel) return;
  panel.hidden = !open;
  trigger.setAttribute('aria-expanded', String(open));
  if (open) panel.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
}
function choosePickerOption(option: HTMLButtonElement): void {
  const panel = option.closest<HTMLElement>('[role="listbox"]');
  const trigger = panel?.parentElement?.querySelector<HTMLButtonElement>('[data-demo="picker"]');
  if (!panel || !trigger) return;
  panel.querySelectorAll<HTMLElement>('[role="option"]').forEach(item => item.setAttribute('aria-selected', String(item === option)));
  trigger.querySelector('.jin-select-field__value')?.replaceChildren(option.dataset.pickerValue ?? option.textContent?.trim() ?? '');
  panel.hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  trigger.focus();
}
guideRoot.addEventListener('keydown', event => {
  const noteActionTrigger = (event.target as HTMLElement).closest<HTMLElement>('[data-note-actions-trigger]');
  if (noteActionTrigger && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault();
    const noteActions = noteActionTrigger.closest<HTMLDetailsElement>('.ds-demo-note-actions');
    const menu = noteActions?.querySelector<HTMLElement>('[role="menu"]');
    if (!noteActions || !menu) return;
    noteActions.open = true;
    noteActionTrigger.setAttribute('aria-expanded', 'true');
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    (event.key === 'ArrowDown' ? items[0] : items.at(-1))?.focus();
    return;
  }
  const item = (event.target as HTMLElement).closest<HTMLElement>('[role="menuitem"]');
  const menu = item?.closest<HTMLElement>('[role="menu"]');
  if (!item || !menu || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  const index = items.indexOf(item);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
  items[next]?.focus();
});
guideRoot.addEventListener('keydown', event => {
  const trigger = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-demo="picker"]');
  if (trigger && ['ArrowDown', 'Enter', ' '].includes(event.key)) {
    event.preventDefault();
    togglePicker(trigger, true);
    return;
  }
  const option = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-demo="picker-option"]');
  const panel = option?.closest<HTMLElement>('[role="listbox"]');
  if (!option || !panel) return;
  const options = Array.from(panel.querySelectorAll<HTMLButtonElement>('[data-demo="picker-option"]'));
  const index = options.indexOf(option);
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length;
    options[next]?.focus();
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    choosePickerOption(option);
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    const pickerTrigger = panel.parentElement?.querySelector<HTMLButtonElement>('[data-demo="picker"]');
    if (pickerTrigger) togglePicker(pickerTrigger, false);
    pickerTrigger?.focus();
  }
});
function closeTransient(target?: EventTarget | null): void {
  const element = target instanceof Element ? target : null;
  selectAll<HTMLElement>('.ds-demo-menu:not([hidden]), .ds-demo-popover > [role="dialog"]:not([hidden])').forEach(panel => {
    if (element && panel.parentElement?.contains(element)) return;
    panel.hidden = true;
    panel.parentElement?.querySelector<HTMLButtonElement>('[data-demo="menu"], [data-demo="popover"]')?.setAttribute('aria-expanded', 'false');
  });
  selectAll<HTMLDetailsElement>('.ds-demo-note-actions[open]').forEach(menu => {
    if (!target || !menu.contains(target as Node)) {
      menu.open = false;
      menu.querySelector<HTMLElement>('[data-note-actions-trigger]')?.setAttribute('aria-expanded', 'false');
    }
  });
  selectAll<HTMLDetailsElement>('.ds-demo-toolbar-more[open]').forEach(menu => {
    if (!target || !menu.contains(target as Node)) menu.open = false;
  });
  selectAll<HTMLElement>('.ds-demo-picker [role="listbox"]:not([hidden])').forEach(panel => {
    if (!element || !panel.parentElement?.contains(element)) {
      panel.hidden = true;
      panel.parentElement?.querySelector<HTMLButtonElement>('[data-demo="picker"]')?.setAttribute('aria-expanded', 'false');
    }
  });
}
document.addEventListener('pointerdown', event => closeTransient(event.target));
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const active = document.activeElement;
  const panel = active?.closest<HTMLElement>('.ds-demo-menu, .ds-demo-popover > [role="dialog"], .cm-toolbar__more-panel');
  const noteActions = active?.closest<HTMLDetailsElement>('.ds-demo-note-actions');
  const picker = active?.closest<HTMLElement>('.ds-demo-picker');
  closeTransient();
  if (panel) panel.parentElement?.querySelector<HTMLElement>('[data-demo="menu"], [data-demo="popover"]')?.focus();
  if (noteActions) noteActions.querySelector<HTMLElement>('[data-note-actions-trigger]')?.focus();
  if (panel?.matches('.cm-toolbar__more-panel')) panel.closest<HTMLDetailsElement>('.cm-toolbar__more')?.querySelector<HTMLElement>('summary')?.focus();
  if (picker) picker.querySelector<HTMLElement>('[data-demo="picker"]')?.focus();
});
guideRoot.addEventListener('input', event => {
  const target = event.target as HTMLInputElement;
  if (target.matches('[data-search]')) filter(target.value);
  if (target.matches('[data-text-size]')) setTextScale(target.value);
  if (target.matches('[data-demo="range"]')) target.parentElement?.querySelector('output')?.replaceChildren(`${target.value}%`);
});
guideRoot.addEventListener('change', event => {
  const target = event.target as HTMLInputElement;
  if (target.matches('[data-contrast]')) document.documentElement.dataset.increaseContrast = target.checked ? '1' : '0';
  if (target.matches('[data-motion]')) document.documentElement.dataset.reduceMotion = target.checked ? '1' : '0';
});
