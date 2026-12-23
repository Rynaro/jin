import '../styles/token-reference.css';

type TokenGroup =
  | 'Type'
  | 'Surface'
  | 'Text'
  | 'Action'
  | 'Feedback'
  | 'Shape'
  | 'Spacing'
  | 'Elevation'
  | 'Motion'
  | 'Targets';

interface TokenEntry {
  name: string;
  group: TokenGroup;
  use: string;
}

const tokens: readonly TokenEntry[] = [
  { name: '--font-text', group: 'Type', use: 'Operational UI, controls, metadata, and route content.' },
  { name: '--font-display', group: 'Type', use: 'Prominent route titles that need the shared Jin voice.' },
  { name: '--font-mono', group: 'Type', use: 'Code, identifiers, and values that benefit from fixed-width reading.' },
  { name: '--text-large-title-size', group: 'Type', use: 'The largest page-level title, used sparingly.' },
  { name: '--text-title1-size', group: 'Type', use: 'A clear route or primary section title.' },
  { name: '--text-title2-size', group: 'Type', use: 'A major section title below the route level.' },
  { name: '--text-title3-size', group: 'Type', use: 'A compact local heading.' },
  { name: '--text-headline-size', group: 'Type', use: 'Emphasized labels and row titles.' },
  { name: '--text-body-size', group: 'Type', use: 'Default readable product copy.' },
  { name: '--text-callout-size', group: 'Type', use: 'Supporting copy near an action or status.' },
  { name: '--text-footnote-size', group: 'Type', use: 'Secondary metadata that remains readable at scale.' },
  { name: '--workspace-canvas', group: 'Surface', use: 'The continuous paper-like working canvas.' },
  { name: '--workspace-chrome', group: 'Surface', use: 'Persistent app chrome and navigation surfaces.' },
  { name: '--workspace-context', group: 'Surface', use: 'Adjacent context that supports the active work.' },
  { name: '--workspace-transient', group: 'Surface', use: 'Transient menus and popovers over the workspace.' },
  { name: '--bg-elevated', group: 'Surface', use: 'An elevated sheet, dialog, or layered control surface.' },
  { name: '--bg-elevated-2', group: 'Surface', use: 'A secondary elevated tier when a layer needs separation.' },
  { name: '--workspace-row-hover', group: 'Surface', use: 'A quiet hover wash for an interactive row.' },
  { name: '--workspace-row-selected', group: 'Surface', use: 'The selected row without inventing a route-specific fill.' },
  { name: '--label', group: 'Text', use: 'Primary reading text and control labels.' },
  { name: '--label-secondary', group: 'Text', use: 'Supporting metadata and explanatory copy.' },
  { name: '--label-tertiary', group: 'Text', use: 'Low-priority supporting detail; never the only status cue.' },
  { name: '--ink-primary', group: 'Text', use: 'Authored writing and the Nanquim writing surface.' },
  { name: '--ink-muted', group: 'Text', use: 'Supporting authored prose and muted editor detail.' },
  { name: '--accent', group: 'Action', use: 'The shared indigo identity for selected and active intent.' },
  { name: '--accent-text', group: 'Action', use: 'Accent-colored text on a neutral surface.' },
  { name: '--action-primary-fill', group: 'Action', use: 'A primary action that advances the current task.' },
  { name: '--action-danger-fill', group: 'Action', use: 'A confirmed destructive action.' },
  { name: '--capture-vermilion', group: 'Action', use: 'The warm entry point for capture, not ordinary navigation.' },
  { name: '--seal', group: 'Action', use: 'The sparse cinnabar identity accent and explicit intent.' },
  { name: '--feedback-success-text', group: 'Feedback', use: 'A confirmed successful outcome, alongside text or an icon.' },
  { name: '--feedback-warning-text', group: 'Feedback', use: 'A recoverable warning that needs attention.' },
  { name: '--feedback-danger-text', group: 'Feedback', use: 'An error or harmful outcome that needs recovery.' },
  { name: '--state-warning-wash', group: 'Feedback', use: 'A restrained warning background paired with clear copy.' },
  { name: '--state-danger-wash', group: 'Feedback', use: 'A restrained error background paired with clear copy.' },
  { name: '--callout-info-wash', group: 'Feedback', use: 'Informational context that does not interrupt work.' },
  { name: '--radius-xs', group: 'Shape', use: 'Small, tightly nested elements.' },
  { name: '--radius-sm', group: 'Shape', use: 'Compact controls and inner surfaces.' },
  { name: '--radius-md', group: 'Shape', use: 'Standard controls and cards.' },
  { name: '--radius-lg', group: 'Shape', use: 'Larger panels and contextual surfaces.' },
  { name: '--radius-capsule', group: 'Shape', use: 'Pills, compact status, and segmented affordances.' },
  { name: '--space-half', group: 'Spacing', use: 'The four-point subdivision for tight related detail.' },
  { name: '--space-1', group: 'Spacing', use: 'A compact gap between related controls or labels.' },
  { name: '--space-2', group: 'Spacing', use: 'Default internal control and row rhythm.' },
  { name: '--space-3', group: 'Spacing', use: 'A comfortable gap between local groups.' },
  { name: '--space-4', group: 'Spacing', use: 'A section-level gap or generous panel padding.' },
  { name: '--space-6', group: 'Spacing', use: 'A major separation between distinct work areas.' },
  { name: '--elevation-shadow-subtle', group: 'Elevation', use: 'A restrained lift for a control above its paper surface.' },
  { name: '--elevation-shadow', group: 'Elevation', use: 'A clear but calm lift for a floating surface.' },
  { name: '--dialog-elevation', group: 'Elevation', use: 'The shadow contract for dialogs and sheets.' },
  { name: '--popover-elevation', group: 'Elevation', use: 'The shadow contract for transient menus and popovers.' },
  { name: '--duration-fast', group: 'Motion', use: 'Short feedback such as hover, pressed, or focus changes.' },
  { name: '--duration-base', group: 'Motion', use: 'The default transition for a component state change.' },
  { name: '--duration-slow', group: 'Motion', use: 'A spatial change that benefits from a little more context.' },
  { name: '--ease-standard', group: 'Motion', use: 'The default motion curve for ordinary state changes.' },
  { name: '--ease-decelerate', group: 'Motion', use: 'An entering element settling into the workspace.' },
  { name: '--workspace-enter-transition', group: 'Motion', use: 'A route or layered surface entering view.' },
  { name: '--control-height', group: 'Targets', use: 'The standard desktop control height.' },
  { name: '--control-height-prominent', group: 'Targets', use: 'A prominent primary control height.' },
  { name: '--desktop-hit-target', group: 'Targets', use: 'The minimum target for precise-pointer desktop controls.' },
  { name: '--coarse-hit-target', group: 'Targets', use: 'The minimum target for touch and coarse pointers.' },
  { name: '--toolbar-height', group: 'Targets', use: 'The shared working toolbar height.' },
  { name: '--app-rail-width', group: 'Targets', use: 'The full workspace navigation rail width.' },
  { name: '--sidebar-compact-width', group: 'Targets', use: 'The compact rail width with icon-only navigation.' },
  { name: '--icon-size-standard', group: 'Targets', use: 'The standard icon size inside a control.' },
];

const cleanups = new WeakMap<HTMLElement, () => void>();

function isColor(value: string): boolean {
  return Boolean(value) && CSS.supports('color', value);
}

function filterValue(value: string): string {
  return value.trim().toLocaleLowerCase();
}

/** Mounts the live, non-persistent CSS token inspector used by the design-system guide. */
export function mountTokenReference(host: HTMLElement): void {
  cleanups.get(host)?.();
  host.replaceChildren();

  const section = document.createElement('section');
  section.className = 'jin-token-reference';
  section.setAttribute('aria-labelledby', 'jin-token-reference-title');
  section.innerHTML = `<details><summary aria-expanded="false"><span><span class="jin-token-reference__eyebrow">Foundations</span><strong id="jin-token-reference-title">Token reference</strong><small>Live values from the current Jin preferences</small></span><span class="jin-token-reference__summary-action" aria-hidden="true">Browse <span class="jin-chevron jin-chevron--disclosure" data-direction="right"></span></span></summary><div class="jin-token-reference__body"><div class="jin-token-reference__tools"><label class="jin-token-reference__search"><span>Search tokens</span><input type="search" data-token-search autocomplete="off" placeholder="Name, group, or use" /></label><div class="jin-token-reference__filters" role="group" aria-label="Filter tokens"><button type="button" aria-pressed="true" data-token-group="all">All</button>${Array.from(new Set(tokens.map(token => token.group))).map(group => `<button type="button" aria-pressed="false" data-token-group="${group}">${group}</button>`).join('')}</div></div><p class="jin-token-reference__count" data-token-count aria-live="polite"></p><ul class="jin-token-reference__list" data-token-list></ul><p class="jin-token-reference__empty" data-token-empty hidden>No tokens match that search. Try a group or token name.</p><p class="jin-token-reference__status" data-token-status aria-live="polite" aria-atomic="true"></p></div></details>`;
  host.append(section);

  const details = section.querySelector<HTMLDetailsElement>('details');
  details?.addEventListener('toggle', () => details.querySelector('summary')?.setAttribute('aria-expanded', String(details.open)));

  const list = section.querySelector<HTMLUListElement>('[data-token-list]');
  const search = section.querySelector<HTMLInputElement>('[data-token-search]');
  const count = section.querySelector<HTMLElement>('[data-token-count]');
  const empty = section.querySelector<HTMLElement>('[data-token-empty]');
  const status = section.querySelector<HTMLElement>('[data-token-status]');
  if (!list || !search || !count || !empty || !status) return;

  let selectedGroup = 'all';
  let announceTimer: number | undefined;
  const computed = (): CSSStyleDeclaration => getComputedStyle(document.documentElement);

  const render = (): void => {
    const query = filterValue(search.value);
    const values = computed();
    const visible = tokens.filter(token => selectedGroup === 'all' || token.group === selectedGroup)
      .filter(token => !query || filterValue(`${token.name} ${token.group} ${token.use}`).includes(query));
    count.textContent = `${visible.length} of ${tokens.length} live tokens`;
    empty.hidden = visible.length > 0;
    list.replaceChildren(...visible.map(token => {
      const value = values.getPropertyValue(token.name).trim() || 'Not resolved';
      const item = document.createElement('li');
      item.className = 'jin-token-reference__item';
      const valueMarkup = isColor(value) ? `<span class="jin-token-reference__swatch" aria-hidden="true"></span>` : '';
      item.innerHTML = `<div class="jin-token-reference__token"><span class="jin-token-reference__group">${token.group}</span><code>${token.name}</code><p>${token.use}</p></div><div class="jin-token-reference__value">${valueMarkup}<output title="Current computed value"></output><button type="button" aria-label="Copy ${token.name}">Copy name</button></div>`;
      const output = item.querySelector<HTMLOutputElement>('output');
      const swatch = item.querySelector<HTMLElement>('.jin-token-reference__swatch');
      if (output) output.value = value;
      if (swatch) swatch.style.backgroundColor = value;
      item.querySelector('button')?.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(token.name);
          status.textContent = `Copied ${token.name}.`;
        } catch {
          status.textContent = `Could not copy ${token.name}; select the name and copy it.`;
        }
        window.clearTimeout(announceTimer);
        announceTimer = window.setTimeout(() => { status.textContent = ''; }, 2200);
      });
      return item;
    }));
  };

  const updateGroup = (button: HTMLButtonElement): void => {
    selectedGroup = button.dataset.tokenGroup ?? 'all';
    section.querySelectorAll<HTMLButtonElement>('[data-token-group]').forEach(control => control.setAttribute('aria-pressed', String(control === button)));
    render();
  };
  search.addEventListener('input', render);
  section.querySelectorAll<HTMLButtonElement>('[data-token-group]').forEach(button => button.addEventListener('click', () => updateGroup(button)));
  const observer = new MutationObserver(render);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-appearance', 'data-text-scale', 'data-increase-contrast', 'data-reduce-motion', 'data-reduce-transparency', 'style'] });
  const mediaQueries = ['(prefers-color-scheme: dark)', '(prefers-contrast: more)', '(prefers-reduced-motion: reduce)', '(forced-colors: active)'].map(query => matchMedia(query));
  mediaQueries.forEach(query => query.addEventListener('change', render));
  render();
  cleanups.set(host, () => {
    observer.disconnect();
    mediaQueries.forEach(query => query.removeEventListener('change', render));
    window.clearTimeout(announceTimer);
  });
}
