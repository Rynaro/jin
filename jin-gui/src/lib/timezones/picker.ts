import TIMEZONE_CATALOG from './catalog.json';

/**
 * Jin's complete core-owned TZID catalog, bundled with the desktop UI so it is
 * available before any bridge call and behaves the same in every WebView.
 */
export function timezoneCatalog(): readonly string[] { return TIMEZONE_CATALOG; }

function normalize(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().replace(/[_/]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function matches(zone: string, query: string): boolean {
  const normalized = normalize(query);
  return !normalized || normalize(zone).includes(normalized);
}

/**
 * Accessible, exact-TZID field. The input remains the canonical mutable
 * value, while the adjacent list makes every supported time zone browseable
 * and lets city-only terms such as "Denver" and "Kathmandu" find a zone.
 */
export class TimezonePicker {
  private static readonly instances = new WeakMap<HTMLInputElement, TimezonePicker>();
  private readonly input: HTMLInputElement;
  private readonly root: HTMLDivElement;
  private readonly toggle: HTMLButtonElement;
  private readonly list: HTMLDivElement;
  private portalHost: HTMLElement;
  private readonly connectionObserver: MutationObserver;
  private wasConnected = false;
  private zones: readonly string[] = [];
  private query = '';
  private active = 0;
  private navigated = false;
  private openedValue = '';
  private suppressInput = false;

  constructor(input: HTMLInputElement) {
    this.input = input;
    this.root = document.createElement('div');
    this.root.className = 'timezone-picker';
    input.before(this.root);
    this.root.append(input);
    input.removeAttribute('list');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    if (!input.getAttribute('aria-label') && !this.labelText()) input.setAttribute('aria-label', 'Time zone');

    this.toggle = document.createElement('button');
    this.toggle.type = 'button';
    this.toggle.className = 'timezone-picker__toggle';
    this.toggle.setAttribute('aria-label', 'Browse all time zones');
    this.toggle.setAttribute('aria-expanded', 'false');
    this.toggle.textContent = 'Browse';
    this.list = document.createElement('div');
    this.list.className = 'timezone-picker__list hidden';
    this.list.id = `${input.id || `timezone-${Math.random().toString(36).slice(2)}`}-options`;
    this.list.setAttribute('role', 'listbox');
    this.list.setAttribute('aria-label', 'Time zones');
    input.setAttribute('aria-controls', this.list.id);
    this.root.append(this.toggle);
    this.portalHost = input.closest('dialog') ?? document.body;
    this.portalHost.append(this.list);
    input.addEventListener('input', this.onInput);
    input.addEventListener('focus', () => this.open());
    input.addEventListener('keydown', this.onKeydown);
    input.addEventListener('blur', this.closeAfterPointer);
    this.toggle.addEventListener('pointerdown', event => event.preventDefault());
    window.addEventListener('resize', this.onViewportChanged);
    window.addEventListener('scroll', this.onViewportChanged, true);
    this.toggle.addEventListener('click', () => {
      if (this.isOpen()) { this.close(); return; }
      this.input.focus();
      if (!this.isOpen()) this.open();
    });
    this.zones = timezoneCatalog();
    TimezonePicker.instances.set(input, this);
    this.wasConnected = this.root.isConnected;
    this.connectionObserver = new MutationObserver(() => {
      if (this.root.isConnected) this.wasConnected = true;
      else if (this.wasConnected) this.destroy();
    });
    this.connectionObserver.observe(document.body, { childList: true, subtree: true });
  }

  private labelText(): string {
    if (!this.input.id) return '';
    return document.querySelector<HTMLLabelElement>(`label[for="${this.input.id}"]`)?.textContent?.trim() || '';
  }

  private filtered(): readonly string[] { return this.zones.filter(zone => matches(zone, this.query)); }

  private render(): void {
    const zones = this.filtered();
    this.active = Math.min(this.active, Math.max(0, zones.length - 1));
    this.list.replaceChildren(...zones.map((zone, index) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'timezone-picker__option';
      option.id = `${this.list.id}-option-${index}`;
      option.setAttribute('role', 'option');
      option.tabIndex = -1;
      option.classList.toggle('is-active', this.isOpen() && index === this.active);
      option.setAttribute('aria-selected', String(zone === this.input.value));
      option.textContent = zone;
      option.addEventListener('pointerdown', event => event.preventDefault());
      option.addEventListener('click', () => this.choose(zone));
      return option;
    }));
    this.syncActiveOption(zones.length);
  }

  private syncActiveOption(count = this.filtered().length): void {
    for (const option of this.list.querySelectorAll<HTMLElement>('.timezone-picker__option')) {
      const index = Number(option.id.slice(option.id.lastIndexOf('-') + 1));
      option.classList.toggle('is-active', this.isOpen() && index === this.active);
    }
    if (this.isOpen() && count) this.input.setAttribute('aria-activedescendant', `${this.list.id}-option-${this.active}`);
    else this.input.removeAttribute('aria-activedescendant');
  }

  private choose(zone: string): void {
    this.input.value = zone;
    this.input.dispatchEvent(new Event('input', { bubbles: true }));
    this.input.dispatchEvent(new Event('change', { bubbles: true }));
    this.close();
    this.input.focus();
  }

  private readonly onInput = (): void => {
    if (this.suppressInput) return;
    this.query = this.input.value;
    const exact = this.filtered().findIndex(zone => normalize(zone) === normalize(this.query));
    this.active = exact >= 0 ? exact : 0;
    this.navigated = false;
    this.render(); this.open(false);
  };
  private readonly open = (resetQuery = true): void => {
    if (!this.zones.length) return;
    const wasOpen = this.isOpen();
    if (!wasOpen) {
      this.openedValue = this.input.value;
      if (resetQuery) { this.query = ''; this.active = 0; this.navigated = false; }
    }
    this.resolvePortalHost();
    this.root.dataset.open = 'true';
    this.list.classList.remove('hidden');
    this.input.setAttribute('aria-expanded', 'true');
    this.toggle.setAttribute('aria-expanded', 'true');
    if (!wasOpen) this.render();
    this.positionList();
  };
  private close(): void {
    delete this.root.dataset.open;
    this.list.classList.add('hidden');
    this.input.setAttribute('aria-expanded', 'false');
    this.toggle.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
  }
  private isOpen(): boolean { return this.input.getAttribute('aria-expanded') === 'true'; }
  private resolvePortalHost(): void {
    const host = this.input.closest<HTMLElement>('dialog') ?? document.body;
    if (host !== this.portalHost || this.list.parentElement !== host) {
      this.portalHost = host;
      host.append(this.list);
    }
  }
  private positionList(): void {
    const rect = this.root.getBoundingClientRect();
    const hostRect = this.portalHost === document.body
      ? { left: -window.scrollX, top: -window.scrollY, bottom: window.innerHeight }
      : this.portalHost.getBoundingClientRect();
    const edge = 8;
    const boundsTop = this.portalHost === document.body ? 0 : Math.max(0, hostRect.top);
    const boundsBottom = this.portalHost === document.body ? window.innerHeight : Math.min(window.innerHeight, hostRect.bottom);
    const below = boundsBottom - rect.bottom - edge;
    const above = rect.top - boundsTop - edge;
    const opensUp = below < 220 && above > below;
    const maxHeight = Math.max(0, Math.min(288, opensUp ? above : below));
    this.list.dataset.placement = opensUp ? 'top' : 'bottom';
    this.list.style.maxHeight = `${maxHeight}px`;
    this.list.style.left = `${rect.left - hostRect.left}px`;
    this.list.style.width = `${rect.width}px`;
    // Once constrained and sized, use the actual rendered height so a
    // narrowly filtered menu stays beside its field rather than floating 288px away.
    const renderedHeight = Math.min(maxHeight, this.list.offsetHeight || maxHeight);
    this.list.style.insetBlockStart = `${(opensUp ? rect.top - renderedHeight - 6 : rect.bottom + 6) - hostRect.top}px`;
    this.list.style.insetBlockEnd = 'auto';
  }
  private readonly closeAfterPointer = (): void => queueMicrotask(() => {
    if (!this.root.contains(document.activeElement)) this.close();
  });
  private readonly onViewportChanged = (event?: Event): void => {
    if (event?.type === 'scroll' && (event.target === this.list || event.composedPath().includes(this.list))) return;
    this.close();
  };
  private readonly onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.isOpen()) {
      event.preventDefault();
      if (this.input.value !== this.openedValue) {
        this.input.value = this.openedValue;
        this.suppressInput = true;
        this.input.dispatchEvent(new Event('input', { bubbles: true }));
        this.suppressInput = false;
      }
      this.close();
      return;
    }
    const zones = this.filtered();
    if (!zones.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); this.open();
      this.active = (this.active + (event.key === 'ArrowDown' ? 1 : -1) + zones.length) % zones.length; this.navigated = true;
      this.syncActiveOption(zones.length); (this.list.children[this.active] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' }); return;
    }
    if (event.key === 'Enter' && this.isOpen()) {
      const exact = zones.find(zone => normalize(zone) === normalize(this.input.value));
      if (this.navigated || this.query) { event.preventDefault(); this.choose(this.navigated ? zones[this.active] : exact ?? zones[this.active]); }
    }
  };

  static enhance(input: HTMLInputElement): TimezonePicker {
    return TimezonePicker.instances.get(input) ?? new TimezonePicker(input);
  }

  private destroy(): void {
    this.connectionObserver.disconnect();
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.onViewportChanged);
      window.removeEventListener('scroll', this.onViewportChanged, true);
    }
    this.list.remove();
    TimezonePicker.instances.delete(this.input);
  }
}

export function enhanceTimezonePicker(input: HTMLInputElement): TimezonePicker {
  return TimezonePicker.enhance(input);
}
