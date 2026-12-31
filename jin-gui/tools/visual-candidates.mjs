/** Deterministic screenshot reference gate; persistent refs are platform-bound evidence. */
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, release, tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, 'dist');
const buildManifest = join(dist, '.jin-visual-build.json');
const fixtureScript = join(root, 'tools', 'tauri-fixture-init.js');
const defaultReferences = join(root, 'visual-references', 'cohesive-workspace-v1');
const artifactRoot = join(root, '..', '.artifacts', 'playwright-mcp', 'ui-ux-overhaul', 'continuation');
const origin = 'http://127.0.0.1:1420';
const mime = new Map([['.css', 'text/css'], ['.html', 'text/html'], ['.js', 'text/javascript'], ['.svg', 'image/svg+xml'], ['.webp', 'image/webp'], ['.woff', 'font/woff'], ['.woff2', 'font/woff2']]);
const scenarios = [
  { id: 'today-dense-390', viewport: { width: 390, height: 844 }, storage: { 'jin.fixture.todayScenario': 'dense' }, section: 'Today — agenda view', ready: '.today-event-row[data-focus-state] .today-event-row__title' },
  { id: 'calendar-dense-1440', viewport: { width: 1440, height: 900 }, storage: { 'jin.fixture.calendarScenario': 'dense' }, section: 'Calendar', ready: '.calendar-day-grid' },
  { id: 'notifications-recovery-1280', viewport: { width: 1280, height: 800 }, storage: { 'jin.fixture.notificationsScenario': 'recovery' }, section: /Notifications/, ready: '[data-notification-select]' },
  { id: 'notes-writing-1280', viewport: { width: 1280, height: 800 }, storage: {}, section: 'Notes', ready: '.browse-row__inner[data-note-id="n1"]' },
  { id: 'tasks-planning-1280', viewport: { width: 1280, height: 800 }, storage: {}, section: 'Tasks', ready: '[data-section-name="tasks"] .task-item' },
];

// These are production-DOM contracts, deliberately separate from the five
// platform-bound raster references above. They exercise the shell modes that
// have the highest cross-route regression risk without asking CI to compare
// pixels from different operating systems.
const responsiveScenarios = [
  { id: 'tasks-compact-320', viewport: { width: 320, height: 720 }, section: 'Tasks', ready: '[data-section-name="tasks"] .task-item', navigation: 'compact', touch: true },
  { id: 'today-compact-390', viewport: { width: 390, height: 844 }, storage: { 'jin.fixture.todayScenario': 'dense' }, section: 'Today — agenda view', ready: '.today-event-row[data-focus-state] .today-event-row__title', navigation: 'compact', touch: true },
  { id: 'notes-medium-760', viewport: { width: 760, height: 1024 }, section: 'Notes', ready: '.browse-row__inner[data-note-id="n1"]', navigation: 'medium', touch: true },
  { id: 'calendar-medium-760', viewport: { width: 760, height: 1024 }, storage: { 'jin.fixture.calendarScenario': 'dense' }, section: 'Calendar', ready: '.calendar-day-grid', navigation: 'medium', touch: true },
  { id: 'calendar-medium-820-footer', viewport: { width: 820, height: 960 }, storage: { 'jin.fixture.calendarScenario': 'dense' }, section: 'Calendar', ready: '.calendar-day-grid', navigation: 'medium', touch: true, footerPath: ['notifications', 'settings'] },
  { id: 'calendar-expanded-1440-footer', viewport: { width: 1440, height: 960 }, storage: { 'jin.fixture.calendarScenario': 'dense' }, section: 'Calendar', ready: '.calendar-day-grid', navigation: 'expanded', footerPath: ['notifications'] },
  { id: 'notifications-expanded-1440-dark', viewport: { width: 1440, height: 900 }, storage: { 'jin.fixture.notificationsScenario': 'recovery' }, section: /Notifications/, ready: '[data-notification-select]', navigation: 'expanded', colorScheme: 'dark' },
  { id: 'settings-compact-320', viewport: { width: 320, height: 720 }, storage: { 'jin.fixture.databaseHealthScenario': 'damaged' }, section: 'Settings', ready: '#text-size-select', navigation: 'compact', touch: true },
];

function parseArgs(argv) {
  const options = { compare: false, record: false, selftest: false, visibleMutation: false, environmentMismatch: false, reason: '', scenarios: [], referenceDir: defaultReferences };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--compare') options.compare = true;
    else if (arg === '--record') options.record = true;
    else if (arg === '--selftest') options.selftest = true;
    else if (arg === '--test-visible-mutation') options.visibleMutation = true;
    else if (arg === '--test-environment-mismatch') options.environmentMismatch = true;
    else if (arg === '--reason' || arg === '--scenario' || arg === '--reference-dir') {
      const value = argv[++index];
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`);
      if (arg === '--reason') options.reason = value.trim();
      if (arg === '--scenario') options.scenarios.push(value);
      if (arg === '--reference-dir') options.referenceDir = normalize(value);
    } else throw new Error(`unknown visual reference option: ${arg}`);
  }
  if (options.selftest && (options.compare || options.record || options.visibleMutation || options.environmentMismatch || options.scenarios.length || options.reason)) throw new Error('--selftest cannot be combined with capture options');
  if (!options.selftest && options.record === options.compare) throw new Error('choose exactly one of --record or --compare');
  if (options.record && !options.reason) throw new Error('reference updates require --record --reason <non-empty reason>');
  if ((options.visibleMutation || options.environmentMismatch) && !options.compare) throw new Error('test mutations require --compare and never update references');
  return options;
}

async function sourceFingerprint() {
  const inputs = [join(root, 'src'), join(root, 'index.html'), join(root, 'vite.config.ts'), fixtureScript]; const files = [];
  async function walk(path) { const info = await stat(path); if (!info.isDirectory()) return files.push(path); for (const entry of await readdir(path, { withFileTypes: true })) if (!entry.name.startsWith('.') && entry.name !== 'node_modules') await walk(join(path, entry.name)); }
  for (const input of inputs) await walk(input);
  const hash = createHash('sha256'); for (const file of files.sort()) { hash.update(file.slice(root.length)); hash.update(await readFile(file)); } return hash.digest('hex');
}
async function assertFreshBuild() {
  await stat(join(dist, 'index.html'));
  const manifest = JSON.parse(await readFile(buildManifest, 'utf8'));
  if (manifest.version !== 1 || manifest.sourceFingerprint !== await sourceFingerprint()) throw new Error('stale production bundle: run npm run visual:compare, npm run visual:record -- --reason <reason>, or npm run visual:selftest');
}
async function browserPath() {
  const configured = chromium.executablePath(); if (await stat(configured).then(() => true).catch(() => false)) return configured;
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), 'Library', 'Caches', 'ms-playwright');
  for (const version of (await readdir(cache, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory() && entry.name.startsWith('chromium_headless_shell-')).sort((a, b) => b.name.localeCompare(a.name))) for (const platform of await readdir(join(cache, version.name), { withFileTypes: true })) { const candidate = join(cache, version.name, platform.name, 'chrome-headless-shell'); if (await stat(candidate).then(() => true).catch(() => false)) return candidate; }
  throw new Error('Playwright Chromium is not installed; run npx playwright install chromium');
}
async function fulfillDist(route) {
  const requestUrl = new URL(route.request().url()); const relative = requestUrl.pathname === '/' ? 'index.html' : decodeURIComponent(requestUrl.pathname).replace(/^\/+/, ''); const file = normalize(join(dist, relative));
  if (!file.startsWith(`${dist}/`) && file !== join(dist, 'index.html')) return route.abort('blockedbyclient');
  try { await route.fulfill({ status: 200, contentType: mime.get(extname(file)) ?? 'application/octet-stream', body: await readFile(file) }); } catch { await route.fulfill({ status: 404, body: 'Not found' }); }
}
async function selectSection(page, name) {
  const link = page.getByRole('navigation', { name: 'Application navigation', exact: true })
    .getByRole('link', typeof name === 'string' ? { name, exact: true } : { name });
  const reveal = page.getByRole('button', { name: 'Show navigation', exact: true });
  if (await reveal.isVisible()) await reveal.click();
  await link.waitFor({ state: 'visible' });
  await link.click();
}

async function assertResponsiveNavigation(page, scenario) {
  const shell = page.locator('.jin-shell');
  const reveal = page.getByRole('button', { name: 'Show navigation', exact: true });
  const navigation = page.getByRole('navigation', { name: 'Application navigation', exact: true });
  const route = navigation.getByRole('link', typeof scenario.section === 'string'
    ? { name: scenario.section, exact: true }
    : { name: scenario.section });

  if (await shell.getAttribute('data-adaptive-nav') !== scenario.navigation) {
    throw new Error(`${scenario.id} expected ${scenario.navigation} navigation presentation`);
  }

  if (scenario.navigation === 'compact') {
    await reveal.waitFor({ state: 'visible' });
    const tabbar = page.getByRole('navigation', { name: 'Primary navigation', exact: true });
    const compactCapture = tabbar.getByRole('button', { name: 'Quick capture', exact: true });
    const compactTasks = tabbar.getByRole('link', { name: 'Tasks', exact: true });
    const compactToday = tabbar.getByRole('link', { name: 'Today', exact: true });
    if (await page.getByRole('button', { name: 'Quick capture', exact: true }).count() !== 1) {
      throw new Error(`${scenario.id} must expose one compact Capture action`);
    }
    if (!await page.locator('.jin-mobile-brand-mark').isVisible()) {
      throw new Error(`${scenario.id} compact header did not render the Jin brand mark`);
    }
    await assertCoarseTarget(compactCapture, scenario.id);
    await compactTasks.click();
    await page.waitForFunction(() => document.querySelector('.jin-mobile-tabbar [data-section="tasks"]')?.getAttribute('aria-current') === 'page');
    await compactToday.click();
    await page.waitForFunction(() => document.querySelector('.jin-mobile-tabbar [data-section="today"]')?.getAttribute('aria-current') === 'page');
    await reveal.click();
    await route.waitFor({ state: 'visible' });
    if (!await tabbar.evaluate(element => 'inert' in element && element.inert)) {
      throw new Error(`${scenario.id} left the compact bar focusable behind its navigation drawer`);
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Show navigation');
    if (await tabbar.evaluate(element => 'inert' in element && element.inert)) {
      throw new Error(`${scenario.id} did not restore the compact bar after closing its navigation drawer`);
    }
    if (scenario.touch) {
      await assertCoarseTarget(reveal, scenario.id);
      const main = page.getByRole('main');
      for (const [name, dialogName, action] of [
        ['Quick capture', 'Capture or create', compactCapture],
        ['Find', 'Find in Jin', main.getByRole('button', { name: 'Find', exact: true })],
      ]) {
        await assertCoarseTarget(action, scenario.id);
        await action.focus();
        await action.click();
        await page.getByRole('dialog', { name: dialogName, exact: true }).waitFor({ state: 'visible' });
        await page.keyboard.press('Escape');
        await page.waitForFunction(label => document.activeElement?.getAttribute('aria-label') === label, name);
      }
    }
    return;
  }

  if (await reveal.isVisible()) throw new Error(`${scenario.id} exposed a drawer reveal outside compact navigation`);
  await route.waitFor({ state: 'visible' });
  if (scenario.touch) await assertCoarseTarget(route, scenario.id);
  if (scenario.footerPath) await assertFooterUtilityPath(page, navigation, scenario);
}

async function assertFooterUtilityPath(page, navigation, scenario) {
  const calendar = navigation.locator('[data-section="events"]');
  await calendar.click();
  await page.locator('[data-section-name="events"]').waitFor({ state: 'visible' });
  for (const section of scenario.footerPath) {
    const utility = navigation.locator(`[data-section="${section}"]`);
    const geometry = await utility.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const target = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
      return { receivesPointer: target === element || element.contains(target), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
    });
    if (!geometry.receivesPointer) throw new Error(`${scenario.id} ${section} footer utility is covered by route context`);
    if (geometry.scrollWidth > geometry.clientWidth) throw new Error(`${scenario.id} ${section} footer utility overflows horizontally`);
    await utility.click();
    await page.locator(`[data-section-name="${section}"]`).waitFor({ state: 'visible' });
    if (await utility.getAttribute('aria-current') !== 'page') throw new Error(`${scenario.id} ${section} footer utility did not become current`);
  }
}

async function assertCoarseTarget(locator, scenarioId) {
  const box = await locator.boundingBox();
  if (!box || box.width < 44 || box.height < 44) {
    throw new Error(`${scenarioId} coarse-pointer control must be at least 44 by 44 CSS pixels`);
  }
}

async function assertResponsiveContract(page, scenario) {
  await assertResponsiveNavigation(page, scenario);
  await selectSection(page, scenario.section);
  await page.locator(scenario.ready).first().waitFor({ state: 'visible' });
  await page.evaluate(() => document.fonts.ready);

  if (scenario.id === 'today-compact-390') {
    const timeline = await page.locator('.today-event-list:not(.today-event-list--all-day) .today-event-row').first().evaluate(row => {
      const title = row.querySelector('.today-event-row__title');
      const before = getComputedStyle(row, '::before');
      const markerOffset = Number.parseFloat(before.insetInlineStart || before.left);
      const bounds = row.getBoundingClientRect();
      const markerRadius = (Number.parseFloat(before.width) / 2) + Number.parseFloat(before.borderInlineStartWidth);
      return { markerRight: bounds.left + markerOffset + markerRadius, titleLeft: title?.getBoundingClientRect().left ?? 0 };
    });
    if (!Number.isFinite(timeline.markerRight) || timeline.titleLeft <= timeline.markerRight) {
      throw new Error(`${scenario.id} timeline marker overlaps its event title`);
    }
  }

  const reflow = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    dark: matchMedia('(prefers-color-scheme: dark)').matches,
    transitionDurations: Array.from(document.querySelectorAll('.jin-control, .jin-navigation-reveal'))
      .filter(element => element instanceof HTMLElement && element.offsetParent !== null)
      .slice(0, 8)
      .map(element => getComputedStyle(element).transitionDuration),
  }));
  if (reflow.scrollWidth > reflow.clientWidth) {
    throw new Error(`${scenario.id} introduced page-level horizontal overflow (${reflow.scrollWidth}px > ${reflow.clientWidth}px)`);
  }
  if (!reflow.reduced) throw new Error(`${scenario.id} did not enable the reduced-motion media preference`);
  if (scenario.colorScheme === 'dark' && !reflow.dark) throw new Error(`${scenario.id} did not enable dark appearance`);
  if (reflow.transitionDurations.some(duration => duration.split(',').some(value => Number.parseFloat(value) > 0.01))) {
    throw new Error(`${scenario.id} left an animated shared control active under reduced motion`);
  }
}

// Compare real title boxes across routes in one normal-text desktop session.
async function assertWorkspaceTitleAlignment(browser, fixtureSource) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 }, locale: 'en-US', timezoneId: 'UTC',
    reducedMotion: 'reduce', colorScheme: 'light',
  });
  try {
    await context.addInitScript(() => {
      localStorage.setItem('jin_sidebar', JSON.stringify({ version: 2, expanded: false }));
    });
    await context.addInitScript({ content: fixtureSource });
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date('2026-08-20T10:00:00Z'));
    await page.route(`${origin}/**`, fulfillDist);
    await page.goto(`${origin}/`, { waitUntil: 'networkidle' });
    if (!await page.evaluate(() => typeof window.__TAURI_INTERNALS__?.invoke === 'function')) {
      throw new Error('workspace title alignment requires the fixture bridge');
    }
    const shell = page.locator('.jin-shell');
    if (await shell.getAttribute('data-nav-presentation') !== 'desktop' ||
        await shell.getAttribute('data-nav-visible') !== 'false') {
      throw new Error('workspace title alignment requires collapsed desktop navigation');
    }
    const routes = [
      ['Today — agenda view', '.today-workspace-bar__identity'],
      ['Tasks', '.tasks-workspace-title'],
      ['Notes', '.notes-workspace-title'],
      ['Calendar', '.calendar-month-label'],
      [/^Notifications(?:,|$)/, '.notifications-header__title'],
      ['Settings', '.settings-pane:not([hidden]) .settings-pane__title'],
    ];
    let baseline;
    for (const [name, selector] of routes) {
      await selectSection(page, name);
      const title = page.getByRole('main').locator(selector);
      await title.waitFor({ state: 'visible' });
      await page.evaluate(() => document.fonts.ready);
      const geometry = await title.evaluate(element => {
        const bounds = element.getBoundingClientRect();
        const main = document.querySelector('main').getBoundingClientRect();
        return {
          x: bounds.left - main.left, y: bounds.top - main.top,
          fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
        };
      });
      if (!baseline) baseline = geometry;
      for (const key of ['x', 'y', 'fontSize']) {
        if (!Number.isFinite(geometry[key]) || Math.abs(geometry[key] - baseline[key]) > 2) {
          throw new Error(`${name} title ${key} differs from Today (${geometry[key]} vs ${baseline[key]})`);
        }
      }
    }
  } finally {
    await context.close();
  }
}

// Exercise the same calendar toolbar with localized labels and three clocks.
async function assertCalendarHeaderAlignment(browser, fixtureSource) {
  const context = await browser.newContext({
    viewport: { width: 1200, height: 800 }, locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce',
  });
  try {
    await context.addInitScript(() => {
      localStorage.setItem('jin_sidebar', JSON.stringify({ version: 2, expanded: false }));
      localStorage.setItem('jin:event-locale', 'pt-BR');
    });
    await context.addInitScript({ content: fixtureSource });
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date('2026-08-20T10:00:00Z'));
    await page.route(`${origin}/**`, fulfillDist);
    await page.goto(`${origin}/`, { waitUntil: 'networkidle' });
    await page.evaluate(async () => {
      document.documentElement.dataset.nativeMacosOverlay = 'true';
      const config = await window.__TAURI_INTERNALS__.invoke('set_timezones', {
        displayTz: 'America/Sao_Paulo', comparisonTzs: ['America/Edmonton', 'America/Toronto'],
      });
      window.dispatchEvent(new CustomEvent('jin:timezones-changed', { detail: config }));
    });
    await selectSection(page, 'Calendar');
    let baseline;
    for (const mode of ['Mês', 'Semana', 'Dia']) {
      const header = page.locator('.calendar-month-controls:visible');
      const button = header.getByRole('button', { name: mode, exact: true });
      await button.click();
      await page.waitForFunction(label => Array.from(document.querySelectorAll('.calendar-month-controls .calendar-view-switch__button'))
        .some(element => element.textContent === label && element.getAttribute('aria-pressed') === 'true' && element.getBoundingClientRect().width > 0), mode);
      await header.locator('.calendar-timezones__entry').nth(2).waitFor({ state: 'visible' });
      await page.evaluate(() => document.fonts.ready);
      const geometry = await header.evaluate(element => {
        const title = element.querySelector('.calendar-month-label');
        const text = title.querySelector('.calendar-day-title:not(.calendar-day-title--compact)') || title;
        const range = document.createRange();
        range.selectNodeContents(text);
        const textBounds = range.getBoundingClientRect();
        const disclosure = element.querySelector('.jin-page-context-trigger').getBoundingClientRect();
        const box = selector => {
          const rect = element.querySelector(selector).getBoundingClientRect();
          return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        };
        return { gap: disclosure.left - textBounds.right, view: box('.calendar-view-switch'),
          navigation: box('.calendar-month-nav'), add: box('.calendar-global-add') };
      });
      if (geometry.gap < 0 || geometry.gap > 16) throw new Error(`${mode} calendar disclosure is ${geometry.gap}px from title`);
      baseline ??= geometry;
      for (const group of ['view', 'navigation', 'add']) for (const axis of ['x', 'y', 'width', 'height']) {
        if (Math.abs(geometry[group][axis] - baseline[group][axis]) > 2) {
          throw new Error(`${mode} calendar ${group} ${axis} moved (${geometry[group][axis]} vs ${baseline[group][axis]})`);
        }
      }
    }
  } finally {
    await context.close();
  }
}

async function assertCalendarAgendaExpansion(browser, fixtureSource) {
  const context = await browser.newContext({
    viewport: { width: 1200, height: 800 }, locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce',
  });
  try {
    await context.addInitScript(() => {
      localStorage.setItem('jin_sidebar', JSON.stringify({ version: 2, expanded: false }));
      localStorage.setItem('jin.fixture.calendarScenario', 'dense');
    });
    await context.addInitScript({ content: fixtureSource });
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date('2026-08-20T10:00:00Z'));
    await page.route(`${origin}/**`, fulfillDist);
    await page.goto(`${origin}/`, { waitUntil: 'networkidle' });
    await selectSection(page, 'Calendar');
    await page.locator('.calendar-day-button[data-date="2026-08-20"]').click();
    for (const mode of ['Week', 'Day']) {
      await page.locator('.calendar-month-controls:visible').getByRole('button', { name: mode, exact: true }).click();
      const layout = page.locator('.calendar-timegrid__layout:visible');
      const scroller = layout.locator('.calendar-timegrid__scroller');
      const disclosure = layout.locator('.calendar-timegrid__agenda-disclosure');
      await disclosure.waitFor({ state: 'visible' });
      await scroller.evaluate(element => { element.scrollTop = 150; });
      const measure = () => layout.evaluate(element => {
        const grid = element.querySelector('.calendar-timegrid__scroller');
        const agenda = element.querySelector('.calendar-timegrid__agenda-disclosure');
        const box = node => {
          const { top, bottom, height } = node.getBoundingClientRect();
          return { top, bottom, height };
        };
        const items = [...agenda.querySelectorAll('.calendar-timegrid__agenda-item')];
        const agendaBox = box(agenda);
        return { workspace: box(element.closest('.jin-content-body')), layout: box(element), grid: box(grid), agenda: agendaBox, scrollTop: grid.scrollTop,
          visibleItems: items.filter(item => {
            const rect = box(item);
            return rect.height > 0 && rect.top >= agendaBox.top && rect.bottom <= agendaBox.bottom + 1;
          }).length };
      });
      const before = await measure();
      if (Math.abs(before.agenda.bottom - before.workspace.bottom) > 2) {
        throw new Error(`${mode} closed Agenda leaves unused workspace: ${JSON.stringify(before)}`);
      }
      await disclosure.locator('summary').click();
      await page.waitForFunction(() => document.querySelector('.calendar-timegrid__agenda-disclosure[open]'));
      const open = await measure();
      if (open.grid.top !== before.grid.top || open.scrollTop !== before.scrollTop || open.visibleItems < 2 ||
          open.agenda.top < open.grid.bottom - 1 || Math.abs(open.agenda.bottom - open.workspace.bottom) > 2) {
        throw new Error(`${mode} Agenda did not open below the visible timeline: ${JSON.stringify({ before, open })}`);
      }
      const items = disclosure.locator('.calendar-timegrid__agenda-item');
      await items.last().focus();
      for (let index = await items.count() - 1; index > 0; index--) {
        await page.keyboard.press('Shift+Tab');
        const visible = await disclosure.evaluate(element => {
          const active = document.activeElement;
          if (!active?.classList.contains('calendar-timegrid__agenda-item')) return false;
          const item = active.getBoundingClientRect();
          const summary = element.querySelector('summary').getBoundingClientRect();
          return item.top >= summary.bottom - 1 && item.bottom <= element.getBoundingClientRect().bottom + 1;
        });
        if (!visible) throw new Error(`${mode} reverse Agenda navigation obscured a focused item`);
      }
      await disclosure.locator('summary').press('Enter');
      await page.waitForFunction(() => !document.querySelector('.calendar-timegrid__agenda-disclosure[open]'));
      const after = await measure();
      if (Math.abs(after.grid.height - before.grid.height) > 2 || after.scrollTop !== before.scrollTop) {
        throw new Error(`${mode} Agenda did not restore the timeline: ${JSON.stringify({ before, after })}`);
      }
      const track = scroller.locator('.calendar-timegrid__all-day-track');
      await disclosure.locator('summary').click();
      const tallTrack = await track.evaluate(element => {
        const previous = element.style.getPropertyValue('--calendar-all-day-lanes');
        element.style.setProperty('--calendar-all-day-lanes', '20');
        const bands = element.closest('.calendar-timegrid__bands').getBoundingClientRect();
        const viewport = element.closest('.calendar-timegrid__scroller').getBoundingClientRect();
        const result = { scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
          timedSpace: viewport.bottom - bands.bottom };
        element.style.setProperty('--calendar-all-day-lanes', previous);
        return result;
      });
      if (tallTrack.scrollHeight <= tallTrack.clientHeight || tallTrack.timedSpace < 40) {
        throw new Error(`${mode} dense all-day lanes hide timed slots: ${JSON.stringify(tallTrack)}`);
      }
      await disclosure.locator('summary').click();
    }
    await page.setViewportSize({ width: 980, height: 480 });
    for (const mode of ['Week', 'Day']) {
      await page.locator('.calendar-month-controls:visible').getByRole('button', { name: mode, exact: true }).click();
      const disclosure = page.locator('.calendar-timegrid__agenda-disclosure:visible');
      await disclosure.locator('summary').click();
      const lastItem = disclosure.locator('.calendar-timegrid__agenda-item').last();
      await lastItem.focus();
      if (!await lastItem.evaluate(element => document.activeElement === element)) {
        throw new Error(`${mode} short-window Agenda item cannot receive focus`);
      }
      await disclosure.locator('summary').click();
    }
  } finally {
    await context.close();
  }
}

async function runResponsiveContracts() {
  await assertFreshBuild();
  const fixtureSource = await readFile(fixtureScript, 'utf8');
  const browser = await chromium.launch({ executablePath: await browserPath(), headless: true });
  try {
    for (const scenario of responsiveScenarios) {
      const context = await browser.newContext({
        viewport: scenario.viewport,
        locale: 'en-US',
        timezoneId: 'UTC',
        reducedMotion: 'reduce',
        colorScheme: scenario.colorScheme ?? 'light',
        isMobile: Boolean(scenario.touch),
        hasTouch: Boolean(scenario.touch),
      });
      await context.addInitScript(storage => {
        for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
      }, scenario.storage ?? {});
      await context.addInitScript({ content: fixtureSource });
      const page = await context.newPage();
      const errors = [];
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      page.on('pageerror', error => errors.push(error.message));
      try {
        await page.clock.setFixedTime(new Date('2026-08-20T10:00:00Z'));
        await page.route(`${origin}/**`, fulfillDist);
        await page.goto(`${origin}/`, { waitUntil: 'networkidle' });
        const bridge = await page.evaluate(() => typeof window.__TAURI_INTERNALS__?.invoke === 'function');
        if (!bridge) throw new Error(`fixture bridge was not installed before ${scenario.id} boot`);
        await assertResponsiveContract(page, scenario);
        if (errors.length) throw new Error(`${scenario.id} console errors: ${errors.join('\n')}`);
      } finally {
        await context.close();
      }
    }
    await assertWorkspaceTitleAlignment(browser, fixtureSource);
    await assertCalendarHeaderAlignment(browser, fixtureSource);
    await assertCalendarAgendaExpansion(browser, fixtureSource);
  } finally {
    await browser.close();
  }
}
async function assertScenario(page, scenario) {
  await page.locator(scenario.ready).first().waitFor({ state: 'visible' });
  if (scenario.id === 'today-dense-390') {
    const scheduled = await page.getByRole('region', { name: 'Scheduled events' }).getByRole('button', { name: /^Open event:/ }).count();
    const focus = await page.locator('.today-event-row[data-focus-state] .today-event-row__focus-status:not(.hidden)').count();
    if (focus < 2 || scheduled < 12) throw new Error(`dense Today expected two embedded focus statuses and twelve scheduled event controls, found ${focus} and ${scheduled}`);
  }
  else if (scenario.id === 'calendar-dense-1440') { const month = page.getByRole('button', { name: 'Month', exact: true }); if (await month.getAttribute('aria-pressed') !== 'true') await month.click(); const cell = page.locator('.calendar-day-button[data-date="2026-08-20"]').locator('xpath=ancestor::*[contains(@class, "calendar-day-cell")]'); const allEvents = cell.locator('.calendar-event-chip'); const total = await allEvents.count(); if (total !== 16) throw new Error(`dense Calendar expected 16 unique Aug 20 events, found ${total}`); const more = cell.locator('.calendar-event-more'); await more.waitFor({ state: 'visible' }); const visible = await allEvents.evaluateAll(events => events.filter(event => !event.hidden && getComputedStyle(event).display !== 'none').length); if ((await more.getAttribute('aria-label')) !== `${total - visible} More Events`) throw new Error('dense Calendar overflow label did not match rendered event count'); }
  else if (scenario.id === 'notifications-recovery-1280') { await page.getByRole('option', { name: /Vendor contract review/i }).click(); await page.getByRole('button', { name: 'Retry' }).waitFor({ state: 'visible' }); }
  else if (scenario.id === 'notes-writing-1280') await prepareWritingScenario(page);
  else if (scenario.id === 'tasks-planning-1280') {
    const tasks = page.locator('[data-section-name="tasks"]');
    await tasks.getByRole('button', { name: /^Work — Existing work/ }).click();
    await tasks.getByRole('heading', { name: 'Work', exact: true }).waitFor({ state: 'visible' });
    const rows = tasks.locator('.task-item--row[data-task-id]');
    await page.waitForFunction(() => document.querySelectorAll('[data-section-name="tasks"] .task-item--row[data-task-id]').length === 3);
    if (await rows.count() !== 3) throw new Error('Tasks planning reference requires the three Work tasks');
    await tasks.getByRole('textbox', { name: 'New task title', exact: true }).first().waitFor({ state: 'visible' });
    await tasks.getByRole('heading', { name: 'Work', exact: true }).click();
  }
}

async function prepareWritingScenario(page) {
  const notes = page.locator('[data-section-name="notes"]');
  await notes.locator('.browse-row__inner[data-note-id="n1"]').click();
  const editor = notes.locator('.cm-content[contenteditable="true"]');
  await editor.waitFor({ state: 'visible' });
  const title = notes.getByRole('textbox', { name: 'Note title', exact: true });
  await title.fill('Studio journal');
  await editor.click();
  await notes.getByRole('button', { name: 'Studio journal', exact: true }).waitFor({ state: 'visible' });
  const body = 'A few observations from this morning’s walk through the studio.\n\n## Materials and light\n\nThe linen sample softens the afternoon light. Keep it next to the oak, and look at both again before the next review.\n\n## For our next conversation\n\nBring the finish samples to the lighting review. Leave time to compare the reading nook once the sun moves behind the building.';
  await editor.fill(body);
  await page.waitForFunction(expected => {
    const noteBody = document.querySelector('.notes-detail-pane .note-detail__body');
    const saved = document.querySelector('.cm-toolbar__status[data-save-state="saved"]');
    return noteBody?._cmHandle?.getDoc() === expected && Boolean(saved);
  }, body);
  await notes.getByRole('button', { name: 'Hide note library', exact: true }).focus();
  const activeRow = notes.locator('.browse-row__inner[data-note-id="n1"][aria-current="page"]');
  await activeRow.waitFor({ state: 'visible' });
  const expectedExcerpt = Array.from(body.split(/\p{White_Space}+/u).filter(Boolean).join(' ')).slice(0, 200).join('');
  await page.waitForFunction(expected => document.querySelector('.browse-row__inner[data-note-id="n1"] .note-row__snippet')?.textContent === expected, expectedExcerpt);
  if (!await editor.isVisible()) throw new Error('Notes writing reference requires a visible editor beside its active library row');
  await notes.getByRole('button', { name: 'Hide note library', exact: true }).waitFor({ state: 'visible' });
  // Filling a long note scrolls to its insertion caret. Capture the document
  // from its natural start after returning focus to the library control.
  const writingScroll = notes.locator('.cm-scroll-region');
  await writingScroll.evaluate(region => region.scrollTo({ top: 0, behavior: 'instant' }));
  if (await writingScroll.evaluate(region => region.scrollTop) !== 0) throw new Error('Notes writing reference did not return to the document start');
}
function selectedScenarios(ids) { const selected = ids.length ? scenarios.filter(scenario => ids.includes(scenario.id)) : scenarios; if (ids.length && (selected.length !== new Set(ids).size || ids.some(id => !scenarios.some(scenario => scenario.id === id)))) throw new Error(`unknown visual scenario; choose one of: ${scenarios.map(scenario => scenario.id).join(', ')}`); return selected; }
async function captureStableScreenshot(page, scenarioId) {
  // The editor interaction can leave the pointer over the More disclosure.
  // Normalize hover before checking its fractional rounded-border paint.
  const viewport = page.viewportSize();
  await page.mouse.move(viewport.width - 1, viewport.height - 1);
  // Require consecutive identical frames before either recording or comparing.
  let previous;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.evaluate(() => new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    }));
    const screenshot = await page.screenshot({ fullPage: true, animations: 'disabled' });
    if (previous?.equals(screenshot)) return screenshot;
    previous = screenshot;
  }
  throw new Error(`${scenarioId} did not reach a stable rendered frame`);
}

async function capture(options, selected = selectedScenarios(options.scenarios), visit) {
  await assertFreshBuild(); const fixtureSource = await readFile(fixtureScript, 'utf8'); const runEvidence = join(artifactRoot, 'visual-failures', `${Date.now()}-${process.pid}`); const browser = await chromium.launch({ executablePath: await browserPath(), headless: true }); const captures = [];
  try { for (const scenario of selected) { const context = await browser.newContext({ viewport: scenario.viewport, locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce' }); await context.addInitScript(storage => { for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value); }, scenario.storage); await context.addInitScript({ content: fixtureSource }); const page = await context.newPage(); const errors = []; page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); }); page.on('pageerror', error => errors.push(error.message));
    try { await page.clock.setFixedTime(new Date('2026-08-20T10:00:00Z')); await page.route(`${origin}/**`, fulfillDist); await page.goto(`${origin}/`, { waitUntil: 'networkidle' }); const bridge = await page.evaluate(async () => { const invoke = window.__TAURI_INTERNALS__?.invoke; return typeof invoke === 'function' ? await invoke('today_projection', { input: { date: '2026-08-20' } }) : null; }); if (!bridge) throw new Error(`fixture bridge was not installed before ${scenario.id} boot`); await selectSection(page, scenario.section); await assertScenario(page, scenario); await page.evaluate(() => document.fonts.ready); if (options.visibleMutation) await page.evaluate(() => { const marker = document.createElement('div'); marker.id = 'jin-visual-regression-mutation'; marker.textContent = 'visual regression mutation'; marker.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#ff00ff;color:#000;font:700 32px sans-serif;padding:24px'; document.body.append(marker); }); if (options.visibleMutation && !await page.locator('#jin-visual-regression-mutation').isVisible()) throw new Error(`visible mutation was not rendered for ${scenario.id}`); const manifest = { version: 2, id: scenario.id, viewport: scenario.viewport, locale: options.environmentMismatch ? 'en-GB' : 'en-US', timezone: 'UTC', reducedMotion: 'reduce', clock: '2026-08-20T10:00:00Z', storage: scenario.storage, browser: await browser.version(), platform: process.platform, os: `${process.platform}-${process.arch} ${release()}`, theme: 'system', fixture: 'tauri-fixture-init.js', fonts: 'bundled Inter + system fallback', reviewStatus: 'agent-reviewed' }; const screenshot = scenario.id === 'notes-writing-1280' && !options.selftest ? await captureStableScreenshot(page, scenario.id) : await page.screenshot({ fullPage: true }); if (errors.length) throw new Error(`${scenario.id} console errors: ${errors.join('\n')}`); const captured = { scenario, manifest, screenshot }; captures.push(captured); if (visit) await visit(page, captured); }
    catch (error) { await mkdir(runEvidence, { recursive: true }); try { await page.screenshot({ path: join(runEvidence, `${scenario.id}.failure.png`), fullPage: true }); } catch {} await writeFile(join(runEvidence, `${scenario.id}.failure.json`), `${JSON.stringify({ id: scenario.id, failure: String(error), console: errors }, null, 2)}\n`); throw error; } finally { await context.close(); }
  } } finally { await browser.close(); } return captures;
}
async function referenceDigest(referenceDir, selected) { const hash = createHash('sha256'); for (const scenario of selected) for (const suffix of ['png', 'json']) { const file = join(referenceDir, `${scenario.id}.${suffix}`); hash.update(file); hash.update(await readFile(file)); } return hash.digest('hex'); }
function sourceContext() {
  const sourceRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: join(root, '..'), encoding: 'utf8' }).trim();
  const workingTree = execFileSync('git', ['status', '--porcelain'], { cwd: join(root, '..'), encoding: 'utf8' }).trim() ? 'dirty' : 'clean';
  return { sourceRevision, workingTree };
}
async function retainMismatchEvidence(options, scenarioId, reference, actual) {
  // The selftest deliberately injects a visible mutation to test rejection.
  if (options.expectedMutation) return;
  const directory = join(artifactRoot, 'visual-failures', `${Date.now()}-${process.pid}`);
  await mkdir(directory, { recursive: true });
  await Promise.all([
    writeFile(join(directory, `${scenarioId}.baseline.png`), reference),
    writeFile(join(directory, `${scenarioId}.actual.png`), actual),
  ]);
}

async function compareCapture(options, { scenario, manifest, screenshot }) {
  const baseline = JSON.parse(await readFile(join(options.referenceDir, `${scenario.id}.json`), 'utf8'));
  delete baseline.reason;
  delete baseline.recordedAt;
  delete baseline.sourceRevision;
  delete baseline.workingTree;
  if (JSON.stringify(baseline) !== JSON.stringify(manifest)) {
    throw new Error(`environment mismatch for ${scenario.id}; persisted references are platform-bound and must not be regenerated during compare`);
  }
  const reference = await readFile(join(options.referenceDir, `${scenario.id}.png`));
  if (!reference.equals(screenshot)) {
    await retainMismatchEvidence(options, scenario.id, reference, screenshot);
    throw new Error(`visual difference for ${scenario.id}: ${createHash('sha256').update(reference).digest('hex')} != ${createHash('sha256').update(screenshot).digest('hex')}`);
  }
}

async function writeCapture(options, { scenario, manifest, screenshot }, context) {
  await mkdir(options.referenceDir, { recursive: true });
  await writeFile(join(options.referenceDir, `${scenario.id}.png`), screenshot);
  await writeFile(join(options.referenceDir, `${scenario.id}.json`), `${JSON.stringify({ ...manifest, reason: options.reason, recordedAt: new Date().toISOString(), ...context }, null, 2)}\n`);
}

async function run(options) {
  const selected = selectedScenarios(options.scenarios);
  const captures = await capture(options, selected);
  if (options.compare) {
    for (const captured of captures) await compareCapture(options, captured);
    return;
  }
  const context = sourceContext();
  for (const captured of captures) await writeCapture(options, captured, context);
}

async function expectRejection(operation, expected) {
  try {
    await operation();
  } catch (error) {
    if (String(error).includes(expected)) return;
    throw error;
  }
  throw new Error(`${expected} unexpectedly accepted`);
}

async function verifyRasterScenario(page, captured, options, context) {
  const { scenario, screenshot } = captured;
  const width = screenshot.readUInt32BE(16);
  const height = screenshot.readUInt32BE(20);
  const rasterContext = await page.context().browser().newContext({
    viewport: { width, height }, deviceScaleFactor: 1,
    locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce',
  });
  const raster = await rasterContext.newPage();
  try {
    await raster.setContent('<!doctype html><html><head><style>html,body{margin:0;padding:0;overflow:hidden}img{display:block}</style></head><body><img alt="Captured scenario"></body></html>');
    await raster.locator('img').evaluate(async (image, input) => {
      image.src = input.url;
      await image.decode();
      const bounds = image.getBoundingClientRect();
      if (image.naturalWidth !== input.width || image.naturalHeight !== input.height ||
          bounds.width !== input.width || bounds.height !== input.height || devicePixelRatio !== 1 ||
          innerWidth !== input.width || innerHeight !== input.height) {
        throw new Error('Raster fixture must render loaded pixels at native 1:1 dimensions');
      }
    }, { url: `data:image/png;base64,${screenshot.toString('base64')}`, width, height });
    const fresh = async () => ({ ...captured, screenshot: await raster.screenshot({ fullPage: true }) });
    const recorded = await fresh();
    if (!recorded.screenshot.equals(screenshot)) throw new Error(`${scenario.id} raster rendering changed the original captured PNG`);
    await writeCapture(options, recorded, context);
    const before = await referenceDigest(options.referenceDir, [scenario]);
    await compareCapture(options, await fresh());
    try {
      await raster.evaluate(() => {
        const marker = document.createElement('div');
        marker.id = 'jin-visual-regression-mutation';
        marker.style.cssText = 'position:fixed;inset:8px auto auto 8px;width:160px;height:80px;background:#ff00ff;z-index:9999';
        document.body.append(marker);
      });
      await raster.locator('#jin-visual-regression-mutation').waitFor({ state: 'visible' });
      await expectRejection(async () => {
        await compareCapture({ ...options, expectedMutation: true }, await fresh());
      }, 'visual difference');
    } finally {
      await raster.locator('#jin-visual-regression-mutation').evaluate(marker => marker.remove());
    }
    await compareCapture(options, await fresh());
    await expectRejection(async () => {
      const current = await fresh();
      await compareCapture(options, { ...current, manifest: { ...current.manifest, locale: 'en-GB' } });
    }, 'environment mismatch');
    if (await referenceDigest(options.referenceDir, [scenario]) !== before) {
      throw new Error(`${scenario.id} selftest modified its reference`);
    }
  } finally {
    await rasterContext.close();
  }
}

async function selftest() {
  const directory = await mkdtemp(join(tmpdir(), 'jin-visual-reference-selftest-'));
  const references = join(directory, 'references');
  const record = { compare: false, record: true, selftest: true, visibleMutation: false, environmentMismatch: false, reason: 'ephemeral detector selftest', scenarios: [], referenceDir: references };
  try {
    const stamp = await readFile(buildManifest);
    await writeFile(buildManifest, '{"version":1,"sourceFingerprint":"stale"}\n');
    try {
      await expectRejection(assertFreshBuild, 'stale production bundle');
    } finally {
      await writeFile(buildManifest, stamp);
    }
    await runResponsiveContracts();
    const context = sourceContext();
    await capture(record, scenarios, async (page, captured) => {
      await verifyRasterScenario(page, captured, record, context);
    });
    const before = await referenceDigest(references, scenarios);
    await expectRejection(() => selectedScenarios(['not-a-scenario']), 'unknown visual scenario');
    await expectRejection(() => parseArgs(['--record', '--reason', 'no mutation writes', '--test-visible-mutation']), 'test mutations require --compare');
    if (await referenceDigest(references, scenarios) !== before) throw new Error('invalid flags modified ephemeral references');
    console.log('visual reference selftest: pass (stale-build → adaptive production-DOM contracts → live UI capture → 1:1 lossless raster record → fresh compare → visible mutation fails → fresh restore → environment mismatch/invalid flags fail; references unchanged)');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
const options = parseArgs(process.argv.slice(2)); if (options.selftest) await selftest(); else await run(options);
