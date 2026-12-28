/** Production-browser smoke for the standalone Jin Design System reference. */
import { chromium } from 'playwright';
import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const GUI_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DIST_ROOT = join(GUI_ROOT, 'dist');
const ORIGIN = 'http://127.0.0.1:1420';
const MIME = new Map([['.css', 'text/css'], ['.html', 'text/html'], ['.js', 'text/javascript'], ['.webp', 'image/webp'], ['.png', 'image/png'], ['.woff2', 'font/woff2']]);

await stat(join(DIST_ROOT, 'design-system.html')).catch(() => { throw new Error('dist/design-system.html is missing. Run pnpm --dir jin-gui build first.'); });

async function executable() {
  const configured = chromium.executablePath();
  if (await stat(configured).then(() => true).catch(() => false)) return configured;
  const cache = process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches', 'ms-playwright') : join(homedir(), '.cache', 'ms-playwright');
  const candidates = (await readdir(cache, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory() && entry.name.startsWith('chromium_headless_shell-')).sort((a, b) => b.name.localeCompare(a.name));
  for (const candidate of candidates) for (const entry of await readdir(join(cache, candidate.name), { withFileTypes: true })) {
    const path = join(cache, candidate.name, entry.name, process.platform === 'win32' ? 'headless_shell.exe' : 'chrome-headless-shell');
    if (await stat(path).then(() => true).catch(() => false)) return path;
  }
  throw new Error('Playwright Chromium is unavailable.');
}

const browser = await chromium.launch({ executablePath: await executable() });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, hasTouch: true, isMobile: false });
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const relative = url.pathname === '/' ? 'design-system.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const source = normalize(join(DIST_ROOT, relative));
    if (!source.startsWith(`${DIST_ROOT}/`) && source !== join(DIST_ROOT, 'design-system.html')) return route.abort();
    try { return route.fulfill({ status: 200, contentType: MIME.get(extname(source)) ?? 'application/octet-stream', body: await readFile(source) }); }
    catch { return route.fulfill({ status: 404, body: 'Not found' }); }
  });
  await page.goto(`${ORIGIN}/design-system.html`);
  await page.getByRole('heading', { name: /Jin’s Design System/i }).waitFor();
  const tokenDetails = page.locator('.jin-token-reference details');
  const tokenSummary = tokenDetails.locator('summary');
  const tokenChevron = tokenSummary.locator('.jin-chevron--disclosure');
  if (await tokenSummary.getAttribute('aria-expanded') !== 'false' || await tokenChevron.count() !== 1 || await tokenChevron.getAttribute('data-direction') !== 'right') {
    throw new Error('Token reference did not render the shared collapsed disclosure chevron.');
  }
  await tokenSummary.click();
  await page.waitForFunction(() => document.querySelector('.jin-token-reference summary')?.getAttribute('aria-expanded') === 'true');
  const documentMetrics = () => page.evaluate(() => ({
    clientHeight: document.documentElement.clientHeight,
    scrollHeight: document.documentElement.scrollHeight,
    scrollTop: document.scrollingElement?.scrollTop ?? window.scrollY,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  const assertNotesContent = async (target, { width, scale = 1 }) => {
    await target.setViewportSize({ width, height: width <= 390 ? 844 : 900 });
    if (width <= 900) await target.getByLabel('Jump to section').selectOption('#notes-content');
    else await target.getByRole('link', { name: 'Notes content', exact: true }).click();
    await target.waitForFunction(() => location.hash === '#notes-content');
    const section = target.locator('#notes-content');
    await section.scrollIntoViewIfNeeded();
    const root = section.locator('.jin-notes-content[data-jin-notes-content-version="1"][data-jin-notes-content-mode="read"]');
    await root.waitFor({ state: 'visible' });
    const headingMetrics = await root.locator('h2').first().evaluate((heading) => {
      const style = getComputedStyle(heading);
      return { fontSize: style.fontSize, lineHeight: style.lineHeight };
    });
    const headingSize = Number.parseFloat(headingMetrics.fontSize);
    const headingLine = Number.parseFloat(headingMetrics.lineHeight);
    const within = (actual, expected) => Number.isFinite(actual) && Math.abs(actual - expected) <= 0.01;
    if (!within(headingSize, 22) || !within(headingLine, 28)) {
      throw new Error(`Notes guide H2 escaped the content contract: ${JSON.stringify(headingMetrics)}`);
    }
    if (await target.locator('.ds-topbar [href="#notes-content"]').getAttribute('aria-current') !== 'location') {
      throw new Error('Notes content navigation did not identify the current section.');
    }
    if (await root.locator('h1, blockquote, .contains-task-list, .jin-table-scroll, .code-block, a').count() < 6) {
      throw new Error('Notes content did not mount the production Markdown specimen.');
    }
    const source = section.locator('.ds-notes-content__source');
    if (!await source.evaluate(element => element instanceof HTMLDetailsElement && element.open)) {
      await source.locator('summary').click();
    }
    await source.locator('pre').waitFor({ state: 'visible' });
    if (!(await source.textContent())?.includes('Sunrise at the bridge')) {
      throw new Error('Notes content source disclosure did not expose the canonical specimen.');
    }
    await target.locator('[data-text-size]').fill(String(scale));
    const metrics = await target.evaluate(() => ({
      root: document.querySelector('#notes-content .jin-notes-content')?.getAttribute('data-jin-notes-content-version'),
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    if (metrics.root !== '1' || metrics.scroll > metrics.client + 1) {
      throw new Error(`Notes content overflowed or lost its versioned root: ${JSON.stringify(metrics)}`);
    }
  };
  const initialDocument = await documentMetrics();
  if (initialDocument.scrollHeight <= initialDocument.clientHeight) {
    throw new Error(`Guide did not create a document scroll range: ${JSON.stringify(initialDocument)}`);
  }
  await assertNotesContent(page, { width: 1280 });
  await assertNotesContent(page, { width: 390, scale: 1.6 });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('[data-text-size]').fill('1');
  await page.mouse.wheel(0, Math.max(320, Math.floor(initialDocument.clientHeight * .75)));
  await page.waitForFunction(() => (document.scrollingElement?.scrollTop ?? window.scrollY) > 0);
  const afterWheel = await documentMetrics();
  await page.keyboard.press('PageDown');
  await page.waitForFunction(previous => (document.scrollingElement?.scrollTop ?? window.scrollY) > previous, afterWheel.scrollTop);
  const governanceLink = page.locator('.ds-topbar').getByRole('link', { name: 'Governance', exact: true });
  await governanceLink.click();
  await page.waitForFunction(() => location.hash === '#governance');
  await page.waitForFunction(() => document.querySelector('.ds-topbar [href="#governance"]')?.getAttribute('aria-current') === 'location');
  if (await governanceLink.getAttribute('aria-current') !== 'location') {
    throw new Error('Desktop section navigation did not identify the current section.');
  }
  const governanceOffset = await page.locator('#governance').evaluate(section => {
    const topbar = document.querySelector('.ds-topbar')?.getBoundingClientRect();
    return { sectionTop: section.getBoundingClientRect().top, stickyEnd: topbar?.bottom ?? 0 };
  });
  if (governanceOffset.sectionTop < governanceOffset.stickyEnd - 1) {
    throw new Error(`Governance anchor was hidden behind sticky navigation: ${JSON.stringify(governanceOffset)}`);
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  const researchLink = page.locator('.ds-topbar').getByRole('link', { name: 'Research', exact: true });
  await researchLink.click();
  await page.waitForFunction(() => document.querySelector('.ds-topbar [href="#references"]')?.getAttribute('aria-current') === 'location');
  await page.waitForFunction(() => {
    const section = document.querySelector('#references');
    if (!section) return false;
    const rect = section.getBoundingClientRect();
    return rect.top < innerHeight && rect.bottom > 0;
  });
  await page.evaluate(() => new Promise(resolve => {
    let stableFrames = 0;
    let previous = document.scrollingElement?.scrollTop ?? window.scrollY;
    const settle = () => {
      const current = document.scrollingElement?.scrollTop ?? window.scrollY;
      stableFrames = current === previous ? stableFrames + 1 : 0;
      previous = current;
      if (stableFrames === 3) resolve(undefined);
      else requestAnimationFrame(settle);
    };
    requestAnimationFrame(settle);
  }));
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.querySelector('.ds-topbar [href="#governance"]')?.getAttribute('aria-current') === 'location');
  if (await page.locator('.ds-component-card').count() < 23) throw new Error('Component catalogue is incomplete.');
  if (await page.locator('.ds-research tbody tr').count() < 32) throw new Error('Research matrix is incomplete.');
  const search = page.getByRole('searchbox', { name: /search components/i });
  await search.fill('checkbox');
  if (!await page.locator('#component-checkbox').isVisible()) throw new Error('Search did not keep the Checkbox entry visible.');
  if (await page.locator('#component-route-header').isVisible()) throw new Error('Search left a non-matching component visible.');
  if (await search.evaluate(element => document.activeElement === element) === false) throw new Error('Search lost focus after filtering.');
  await search.fill('dialog');
  if (!await page.locator('#component-dialog').isVisible()) throw new Error('Search did not accept a successive query.');
  await search.fill('');
  if (await page.locator('[data-no-results]').isVisible()) throw new Error('Search did not clear its empty state.');
  const settingsDemo = page.locator('#component-navigation-row .ds-demo-settings');
  const settingsSummary = settingsDemo.locator('summary');
  await settingsSummary.scrollIntoViewIfNeeded();
  const settingsMetrics = await settingsDemo.evaluate(root => {
    const summary = root.querySelector('summary');
    const choices = [...root.querySelectorAll('button')];
    if (!summary || choices.length < 2) return null;
    const typography = (element) => {
      const style = getComputedStyle(element);
      return { size: style.fontSize, line: style.lineHeight, weight: style.fontWeight };
    };
    return { summary: typography(summary), choice: typography(choices[0]), current: typography(choices.find(choice => choice.getAttribute('aria-current') === 'page') ?? choices[0]) };
  });
  const expectedScope = { size: '15px', line: '20px', weight: '500' };
  const expectedRow = { size: '15px', line: '20px', weight: '400' };
  const expectedCurrent = { size: '15px', line: '20px', weight: '600' };
  if (JSON.stringify(settingsMetrics?.summary) !== JSON.stringify(expectedScope)
    || JSON.stringify(settingsMetrics?.choice) !== JSON.stringify(expectedRow)
    || JSON.stringify(settingsMetrics?.current) !== JSON.stringify(expectedCurrent)) {
    throw new Error(`Settings scope and row typography drifted: ${JSON.stringify(settingsMetrics)}`);
  }
  await settingsSummary.click();
  await page.waitForFunction(() => !document.querySelector('#component-navigation-row .ds-demo-settings details')?.open);
  await settingsSummary.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#component-navigation-row .ds-demo-settings details')?.open === true);
  const settingsChoices = settingsDemo.getByRole('button');
  await settingsChoices.filter({ hasText: 'General' }).click();
  if (await settingsChoices.filter({ hasText: 'General' }).getAttribute('aria-current') !== 'page') throw new Error('Settings context click did not select its row.');
  const calendarChoice = settingsDemo.getByRole('button', { name: 'Calendar', exact: true });
  await calendarChoice.focus();
  await page.keyboard.press('Enter');
  if (await calendarChoice.getAttribute('aria-current') !== 'page') throw new Error('Settings context keyboard activation did not select its row.');
  const listTitle = page.locator('#component-list .ds-demo-list li b').first();
  const listTitleStyle = await listTitle.evaluate(element => {
    const style = getComputedStyle(element);
    return { size: style.fontSize, line: style.lineHeight, weight: style.fontWeight };
  });
  if (JSON.stringify(listTitleStyle) !== JSON.stringify(expectedCurrent)) {
    throw new Error(`List title typography drifted: ${JSON.stringify(listTitleStyle)}`);
  }
  const toolbar = page.getByRole('toolbar', { name: 'Writing tools' });
  const toolbarTools = toolbar.locator(':scope > button, :scope > details > summary');
  if (await toolbarTools.evaluateAll(buttons => buttons.filter(button => button.tabIndex === 0).length) !== 1) throw new Error('Toolbar does not have one roving tab stop.');
  await toolbarTools.nth(0).focus();
  await page.keyboard.press('ArrowRight');
  if (!await toolbarTools.nth(1).evaluate(element => document.activeElement === element)) throw new Error('Toolbar ArrowRight did not move focus.');
  await toolbarTools.nth(3).focus();
  await page.keyboard.press('ArrowDown');
  const more = toolbar.locator('.cm-toolbar__more-trigger');
  const menu = page.getByRole('menu', { name: 'Writing tools actions' });
  await menu.waitFor({ state: 'visible' });
  const toolbarMenuMetrics = await menu.evaluate(element => {
    const panel = element.getBoundingClientRect();
    const trigger = element.closest('details')?.querySelector('summary')?.getBoundingClientRect();
    const rows = [...element.querySelectorAll('[role="menuitem"]')];
    return {
      gap: trigger ? panel.top - trigger.bottom : 0,
      rows: rows.map(row => {
        const style = getComputedStyle(row);
        return { color: style.color, height: row.getBoundingClientRect().height, icon: row.querySelector('svg')?.getBoundingClientRect().width ?? 0 };
      }),
      contained: (() => {
        const stage = element.closest('.ds-demo-stage');
        if (!stage) return false;
        const stageBox = stage.getBoundingClientRect();
        return panel.left >= stageBox.left && panel.right <= stageBox.right;
      })(),
      coarse: matchMedia('(pointer: coarse)').matches,
    };
  });
  const toolbarTarget = toolbarMenuMetrics.coarse ? 44 : 30;
  if (toolbarMenuMetrics.gap < 3 || !toolbarMenuMetrics.contained || toolbarMenuMetrics.rows.some(row => row.icon !== 16 || row.height < toolbarTarget)) {
    throw new Error(`Toolbar More menu lost its command-row geometry: ${JSON.stringify(toolbarMenuMetrics)}`);
  }
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  if (!await more.evaluate(element => document.activeElement === element)) throw new Error('Menu Escape did not return focus to its trigger.');
  const details = page.getByRole('button', { name: 'Event details' });
  await details.click();
  const popover = page.getByRole('dialog', { name: 'Event details' });
  await popover.waitFor({ state: 'visible' });
  const popoverGeometry = await popover.evaluate(element => {
    const trigger = element.parentElement?.querySelector('button')?.getBoundingClientRect();
    const panel = element.getBoundingClientRect();
    const specimen = element.closest('.ds-component-card__specimen')?.getBoundingClientRect();
    return { gap: trigger ? panel.top - trigger.bottom : 0, contained: Boolean(specimen && panel.left >= specimen.left && panel.right <= specimen.right) };
  });
  if (popoverGeometry.gap < 3 || !popoverGeometry.contained) throw new Error(`Popover lost its separated anchored surface: ${JSON.stringify(popoverGeometry)}`);
  await page.keyboard.press('Escape');
  await popover.waitFor({ state: 'hidden' });
  if (!await details.evaluate(element => document.activeElement === element)) throw new Error('Popover Escape did not return focus to its trigger.');
  const archiveTrigger = page.getByRole('button', { name: 'Archive note' });
  await archiveTrigger.click();
  const dialog = page.getByRole('dialog', { name: /Archive this note/i });
  await dialog.waitFor({ state: 'visible' });
  if (!await dialog.getByRole('button', { name: 'Keep note' }).evaluate(element => document.activeElement === element)) throw new Error('Archive confirmation did not focus its safe action.');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  if (!await archiveTrigger.evaluate(element => document.activeElement === element)) throw new Error('Archive confirmation did not return focus to its trigger.');
  const discardTrigger = page.getByRole('button', { name: 'Discard changes' });
  await discardTrigger.click();
  const dangerDialog = page.getByRole('dialog', { name: /Discard unsaved changes/i });
  await dangerDialog.waitFor({ state: 'visible' });
  const dangerButton = dangerDialog.getByRole('button', { name: 'Discard changes' });
  const keepButton = dangerDialog.getByRole('button', { name: 'Keep editing' });
  if (await dangerButton.evaluate(element => getComputedStyle(element).backgroundColor) === await keepButton.evaluate(element => getComputedStyle(element).backgroundColor)) throw new Error('Destructive confirmation lost its danger action fill.');
  await page.keyboard.press('Escape');
  await dangerDialog.waitFor({ state: 'hidden' });
  const checkbox = page.getByLabel('Include completed tasks');
  const checkboxBounds = await checkbox.evaluate(input => {
    const label = input.closest('label');
    const mark = label?.querySelector('.jin-checkbox__mark');
    const text = [...(label?.querySelectorAll('span') ?? [])].find(span => span.textContent?.trim() === 'Include completed tasks');
    return {
      gap: mark && text && typeof mark.getBoundingClientRect === 'function' && typeof text.getBoundingClientRect === 'function'
        ? text.getBoundingClientRect().left - mark.getBoundingClientRect().right : Infinity,
      width: text && typeof text.getBoundingClientRect === 'function' ? text.getBoundingClientRect().width : 0,
    };
  });
  if (checkboxBounds.gap > 24 || checkboxBounds.width < 80) throw new Error(`Checkbox mark and text are not adjacent: ${JSON.stringify(checkboxBounds)}`);
  await checkbox.locator('xpath=..').click();
  if (!await checkbox.isChecked()) throw new Error('Checkbox specimen did not change its native state.');
  const demoSwitch = page.getByRole('switch', { name: 'Reduce motion' });
  const switchThumb = () => demoSwitch.evaluate(input => {
    const track = input.parentElement?.querySelector('.jin-switch__track');
    if (!track) return null;
    const box = track.getBoundingClientRect();
    const style = getComputedStyle(track);
    const thumb = getComputedStyle(track, '::after');
    const matrix = new DOMMatrixReadOnly(thumb.transform === 'none' ? undefined : thumb.transform);
    const left = Number.parseFloat(thumb.left) + matrix.m41 + Number.parseFloat(style.borderLeftWidth);
    const top = Number.parseFloat(thumb.top) + matrix.m42 + Number.parseFloat(style.borderTopWidth);
    const width = Number.parseFloat(thumb.width);
    const height = Number.parseFloat(thumb.height);
    return {
      checked: input.checked,
      border: Number.parseFloat(style.borderLeftWidth),
      insets: { left, top, right: box.width - left - width, bottom: box.height - top - height },
      transform: { x: matrix.m41, y: matrix.m42 },
      size: { width: box.width, height: box.height, thumbWidth: width, thumbHeight: height },
    };
  });
  const assertSwitchThumb = (metrics, checked) => metrics && metrics.border > 0
    && Math.abs(metrics.transform.y + metrics.size.thumbHeight / 2) <= 1
    && Math.abs(metrics.insets.top - 2) <= 1
    && Math.abs(metrics.insets.bottom - 2) <= 1
    && Math.abs((checked ? metrics.insets.right : metrics.insets.left) - 2) <= 1
    && Math.abs((checked ? metrics.insets.left : metrics.insets.right) - 14) <= 1;
  const uncheckedSwitch = await switchThumb();
  await demoSwitch.check({ force: true });
  await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="Reduce motion"]')?.checked === true);
  await page.waitForFunction(() => {
    const track = document.querySelector('[role="switch"][aria-label="Reduce motion"]')?.parentElement?.querySelector('.jin-switch__track');
    if (!track) return false;
    return Math.abs(new DOMMatrixReadOnly(getComputedStyle(track, '::after').transform).m41 - 12) < .1;
  });
  const checkedSwitch = await switchThumb();
  if (uncheckedSwitch?.checked || !checkedSwitch?.checked || !assertSwitchThumb(uncheckedSwitch, false) || !assertSwitchThumb(checkedSwitch, true)) {
    throw new Error(`Switch thumb lost its 2px centered inset: ${JSON.stringify({ uncheckedSwitch, checkedSwitch })}`);
  }
  const nativeCalendar = page.getByLabel('Native calendar');
  const nativeChevron = await nativeCalendar.evaluate(select => ({
    hasWrapper: Boolean(select.closest('.jin-select')),
    chevrons: select.parentElement?.querySelectorAll('.jin-select__chevron.jin-chevron--input').length ?? 0,
    fallbackBackground: getComputedStyle(select).backgroundImage,
  }));
  if (!nativeChevron.hasWrapper || nativeChevron.chevrons !== 1 || nativeChevron.fallbackBackground.includes('linear-gradient')) {
    throw new Error(`Native select did not retain exactly one shared wrapper caret: ${JSON.stringify(nativeChevron)}`);
  }
  const calendarPicker = page.getByRole('combobox', { name: 'Choose a calendar' });
  await calendarPicker.focus();
  await page.keyboard.press('ArrowDown');
  const calendarOptions = page.getByRole('listbox', { name: 'Calendars' });
  await calendarOptions.waitFor({ state: 'visible' });
  if (await calendarPicker.getAttribute('aria-expanded') !== 'true') throw new Error('Custom picker did not expose its open state.');
  if (await calendarPicker.locator('.jin-chevron--picker').getAttribute('data-direction') !== 'down') throw new Error('Custom picker did not use the shared picker chevron.');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await calendarOptions.waitFor({ state: 'hidden' });
  if (!await calendarPicker.getByText('Work', { exact: true }).isVisible()) throw new Error('Custom picker did not apply the keyboard-selected option.');
  await calendarPicker.focus();
  await page.keyboard.press('ArrowDown');
  await calendarOptions.waitFor({ state: 'visible' });
  if (await calendarOptions.getByRole('option', { name: /Work/ }).getAttribute('aria-selected') !== 'true') throw new Error('Custom picker did not mark its selected option.');
  await page.keyboard.press('Escape');
  await calendarOptions.waitFor({ state: 'hidden' });
  if (!await calendarPicker.evaluate(element => document.activeElement === element)) throw new Error('Custom picker Escape did not restore trigger focus.');
  const noteActions = page.locator('[data-note-actions-trigger]');
  await noteActions.click();
  const noteMenu = page.getByRole('menu', { name: 'Note actions' });
  await noteMenu.waitFor({ state: 'visible' });
  const noteMenuContract = await noteMenu.evaluate(menu => {
    const actions = [...menu.querySelectorAll('[role="menuitem"]')];
    const metrics = (element) => {
      const style = getComputedStyle(element);
      const icon = element.querySelector('svg');
      const label = element.querySelector('[data-note-menu-label]') ?? element.lastElementChild;
      const itemBox = element.getBoundingClientRect();
      const iconBox = icon?.getBoundingClientRect();
      const labelBox = label?.getBoundingClientRect();
      return {
        label: element.textContent?.trim(),
        size: style.fontSize,
        line: style.lineHeight,
        weight: style.fontWeight,
        color: style.color,
        minBlockSize: style.minBlockSize,
        icon: icon ? { width: getComputedStyle(icon).width, height: getComputedStyle(icon).height, beforeLabel: Boolean(iconBox && labelBox && iconBox.left <= labelBox.left), contained: Boolean(iconBox && iconBox.left >= itemBox.left && iconBox.right <= itemBox.right) } : null,
      };
    };
    const labelProbe = document.createElement('span');
    labelProbe.style.color = 'var(--label)';
    menu.append(labelProbe);
    const labelColor = getComputedStyle(labelProbe).color;
    labelProbe.remove();
    const regular = actions.filter(action => !action.classList.contains('notes-detail__action-menu-item--danger'));
    const danger = actions.filter(action => action.classList.contains('notes-detail__action-menu-item--danger'));
    return {
      actions: actions.map(metrics),
      groups: [...menu.querySelectorAll('[role="group"]')].map(group => ({ label: group.getAttribute('aria-label'), border: getComputedStyle(group).borderBlockStartWidth })),
      labelColor,
      regularColors: regular.map(action => getComputedStyle(action).color),
      danger: danger.map(metrics),
      coarse: matchMedia('(pointer: coarse)').matches,
    };
  });
  const expectedNoteActions = ['Tags', 'Attach to event', 'Connect note', 'History', 'Archive', 'Delete'];
  const expectedGroups = ['Organize', 'Connect', 'Manage'];
  const expectedNoteActionTypography = { size: '13px', line: '18px', weight: '500', minBlockSize: noteMenuContract.coarse ? '44px' : '34px' };
  const noteActionsAreCompact = noteMenuContract.actions.every(action => JSON.stringify({ size: action.size, line: action.line, weight: action.weight, minBlockSize: action.minBlockSize }) === JSON.stringify(expectedNoteActionTypography));
  const neutralRowsMatch = noteMenuContract.regularColors.every(color => color === noteMenuContract.labelColor);
  const iconsAlign = noteMenuContract.actions.every(action => action.icon?.width === '16px' && action.icon?.height === '16px' && action.icon.beforeLabel && action.icon.contained);
  const [deleteAction] = noteMenuContract.danger;
  if (JSON.stringify(noteMenuContract.actions.map(action => action.label)) !== JSON.stringify(expectedNoteActions)
    || JSON.stringify(noteMenuContract.groups.map(group => group.label)) !== JSON.stringify(expectedGroups)
    || noteMenuContract.groups.slice(1).some(group => !['0.5px', '1px'].includes(group.border))
    || !noteActionsAreCompact
    || !neutralRowsMatch
    || !iconsAlign
    || noteMenuContract.danger.length !== 1
    || deleteAction?.label !== 'Delete'
    || deleteAction.color === noteMenuContract.regularColors[0]) {
    throw new Error(`Note-actions menu drifted from Jin’s grouped command menu: ${JSON.stringify(noteMenuContract)}`);
  }
  const firstNoteAction = noteMenu.getByRole('menuitem', { name: 'Tags' });
  await firstNoteAction.focus();
  await page.keyboard.press('ArrowDown');
  if (!await noteMenu.getByRole('menuitem', { name: 'Attach to event' }).evaluate(element => document.activeElement === element)) {
    throw new Error('Note actions ArrowDown did not keep focus within the ordered command rows.');
  }
  const noteMenuGeometry = await page.evaluate(() => {
    const menu = document.querySelector('[role="menu"][aria-label="Note actions"]');
    const actionMenu = menu?.closest('.ds-demo-note-actions');
    const stage = menu?.closest('.ds-demo-stage');
    const code = menu?.closest('.ds-component-card')?.querySelector('.ds-code');
    if (!menu || !actionMenu || !stage || !code) return null;
    const menuBox = menu.getBoundingClientRect();
    const actionMenuBox = actionMenu.getBoundingClientRect();
    const stageBox = stage.getBoundingClientRect();
    const codeBox = code.getBoundingClientRect();
    return {
      menuBottom: menuBox.bottom,
      codeTop: codeBox.top,
      menuWidth: menuBox.width,
      actionMenuWidth: actionMenuBox.width,
      stageWidth: stageBox.width,
      contained: menuBox.left >= stageBox.left - 1 && menuBox.right <= stageBox.right + 1,
    };
  });
  const fullWidthMenu = noteMenuGeometry && noteMenuGeometry.stageWidth >= 287;
  const correctPanelWidth = noteMenuGeometry && Math.abs(noteMenuGeometry.menuWidth - noteMenuGeometry.actionMenuWidth) <= 1
    && (fullWidthMenu ? Math.abs(noteMenuGeometry.menuWidth - 288) <= 1 : noteMenuGeometry.menuWidth <= noteMenuGeometry.stageWidth + 1)
    && noteMenuGeometry.contained;
  if (!noteMenuGeometry || noteMenuGeometry.menuBottom > noteMenuGeometry.codeTop || !correctPanelWidth) {
    throw new Error(`Note-actions menu collided with the markup block: ${JSON.stringify(noteMenuGeometry)}`);
  }
  await page.keyboard.press('Escape');
  await noteMenu.waitFor({ state: 'hidden' });
  if (!await noteActions.evaluate(element => document.activeElement === element)) throw new Error('Note actions Escape did not return focus to its trigger.');
  const temporalSpecimen = page.locator('[data-component="temporal-editor"]');
  const temporalTrigger = temporalSpecimen.getByRole('button', { name: 'Choose date and time' });
  const persistentTemporalTrigger = page.locator('[data-demo="temporal"]');
  await temporalTrigger.click();
  const temporalDialog = page.locator('.calendar-dialog[open]');
  await temporalDialog.waitFor({ state: 'visible' });
  const temporalWidth = () => temporalDialog.evaluate(dialog => dialog.getBoundingClientRect().width);
  const initialTemporalWidth = await temporalWidth();
  const natural = temporalDialog.locator('.event-when__natural');
  const useNatural = temporalDialog.locator('.event-when__use');
  await natural.fill('not a date');
  await useNatural.click();
  const naturalError = temporalDialog.locator('.event-when__preview[data-state="error"]');
  await naturalError.waitFor();
  const errorTemporalWidth = await temporalWidth();
  await natural.fill('2026-12-24 14:00');
  await useNatural.click();
  await page.waitForFunction(() => !document.querySelector('.calendar-dialog[open] .event-when__natural')?.hasAttribute('aria-invalid'));
  const recoveredTemporalWidth = await temporalWidth();
  if ([errorTemporalWidth, recoveredTemporalWidth].some(width => Math.abs(width - initialTemporalWidth) > 1)) {
    throw new Error(`Temporal editor width changed across error recovery: ${JSON.stringify({ initialTemporalWidth, errorTemporalWidth, recoveredTemporalWidth })}`);
  }
  await natural.fill('2026-12-24 14:00');
  await useNatural.click();
  const dueTime = temporalDialog.getByRole('textbox', { name: 'Due time (optional)' });
  if ((await dueTime.inputValue()) !== '14:00') throw new Error('Temporal editor did not apply natural-language time.');
  await temporalDialog.getByRole('button', { name: 'Set Date' }).click();
  await temporalDialog.waitFor({ state: 'hidden' });
  if (!await persistentTemporalTrigger.evaluate(element => document.activeElement === element)) throw new Error('Temporal editor did not restore focus to its trigger.');
  await persistentTemporalTrigger.click();
  await temporalDialog.waitFor({ state: 'visible' });
  if ((await temporalDialog.getByRole('textbox', { name: 'Due time (optional)' }).inputValue()) !== '14:00') throw new Error('Temporal editor did not retain its committed local example state.');
  await temporalDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await temporalDialog.waitFor({ state: 'hidden' });
  if (!await persistentTemporalTrigger.evaluate(element => document.activeElement === element)) throw new Error('Temporal editor Cancel did not restore focus to its trigger.');
  const eventRange = page.locator('#component-field-group .ds-demo-event-range');
  await eventRange.getByLabel('Start date').fill('2026-09-24');
  await eventRange.getByLabel('End date').fill('2026-09-23');
  await eventRange.getByLabel('End time').fill('10:00');
  await eventRange.getByLabel('End time').blur();
  await eventRange.getByText('The end must be after the start.').waitFor();
  await eventRange.getByLabel('End date').fill('2026-09-24');
  await eventRange.getByLabel('End time').fill('12:00');
  await eventRange.getByLabel('End time').blur();
  if (!await eventRange.locator('[data-event-time-comparison] dd').filter({ hasText: /UTC/ }).isVisible()) throw new Error('Event range specimen did not render its UTC preview.');
  await eventRange.getByRole('checkbox', { name: /all day/i }).locator('xpath=..').click();
  if (!await eventRange.getByLabel('Start time').isDisabled()) throw new Error('All-day state did not preserve real disabled time controls.');
  await page.setViewportSize({ width: 900, height: 700 });
  if (await page.locator('.ds-topbar nav').isVisible()) throw new Error('Tablet guide kept desktop-only section navigation visible.');
  const tabletJump = page.getByLabel('Jump to section');
  if (!await tabletJump.isVisible()) throw new Error('Tablet guide left no section navigation between desktop and mobile layouts.');
  await tabletJump.selectOption('#overview');
  await page.waitForFunction(() => location.hash === '#overview');
  const overviewBeforeManualScroll = await documentMetrics();
  await page.mouse.wheel(0, Math.max(960, Math.floor(overviewBeforeManualScroll.clientHeight * 1.5)));
  await page.waitForFunction(() => (document.querySelector('[aria-label="Jump to section"]') instanceof HTMLSelectElement)
    && document.querySelector('[aria-label="Jump to section"]').value !== '#overview');
  if (await page.evaluate(() => location.hash) !== '#overview') {
    throw new Error('Manual scrolling rewrote the guide URL instead of only synchronizing navigation state.');
  }
  await tabletJump.selectOption('#references');
  await page.waitForFunction(() => location.hash === '#references');
  if (await tabletJump.inputValue() !== '#references') throw new Error('Compact section navigation did not retain its selected destination.');
  const referenceOffset = await page.locator('#references').evaluate(section => {
    const chrome = [...document.querySelectorAll('.ds-topbar, .ds-mobile-jump')]
      .map(element => element.getBoundingClientRect().bottom)
      .reduce((largest, bottom) => Math.max(largest, bottom), 0);
    return { sectionTop: section.getBoundingClientRect().top, stickyEnd: chrome };
  });
  if (referenceOffset.sectionTop < referenceOffset.stickyEnd - 1) {
    throw new Error(`Research anchor was hidden behind compact navigation: ${JSON.stringify(referenceOffset)}`);
  }
  const sectionInsets = await page.locator('.ds-section').evaluateAll(sections => sections.map(section => Number.parseFloat(getComputedStyle(section).paddingBlockStart)));
  if (sectionInsets.some(inset => !Number.isFinite(inset) || inset < 32)) {
    throw new Error(`Guide sections lost their intended breathing room: ${JSON.stringify(sectionInsets)}`);
  }
  const tabletMetrics = await documentMetrics();
  if (tabletMetrics.scrollWidth > tabletMetrics.clientWidth + 1) throw new Error(`Guide overflowed at tablet width: ${JSON.stringify(tabletMetrics)}`);
  await page.setViewportSize({ width: 1090, height: 700 });
  const wideTextSlider = page.locator('[data-text-size]');
  await wideTextSlider.fill('1.6');
  if (await page.locator('.ds-topbar nav').isVisible() || !await tabletJump.isVisible()) {
    throw new Error('Enlarged text left crowded desktop navigation instead of the compact section jump.');
  }
  await wideTextSlider.fill('1');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel('Jump to section').selectOption('#components');
  await page.waitForFunction(() => location.hash === '#components');
  const typeSlider = page.locator('[data-text-size]');
  for (const scale of [1, 1.6]) {
    await typeSlider.fill(String(scale));
    const mode = await page.locator('html').getAttribute('data-text-scale');
    if (mode !== (scale >= 1.25 ? 'accessibility' : 'standard')) throw new Error(`Text preference did not set the expected mode at ${scale}.`);
    const metrics = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
    if (metrics.scroll > metrics.client + 1) throw new Error(`Guide overflowed at ${scale * 100}% text: ${JSON.stringify(metrics)}`);
  }
  const beforeLargeTextScroll = await documentMetrics();
  await page.mouse.wheel(0, Math.max(320, Math.floor(beforeLargeTextScroll.clientHeight * .75)));
  await page.waitForFunction(previous => (document.scrollingElement?.scrollTop ?? window.scrollY) > previous, beforeLargeTextScroll.scrollTop);
  if (errors.length) throw new Error(`Guide emitted console errors: ${errors.join('\n')}`);
  const offline = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const offlineErrors = [];
  offline.on('console', message => { if (message.type() === 'error') offlineErrors.push(message.text()); });
  offline.on('pageerror', error => offlineErrors.push(error.message));
  await offline.goto(pathToFileURL(join(GUI_ROOT, '..', '.artifacts', 'design-system', 'design-system.html')).href);
  await offline.getByRole('heading', { name: /Jin’s Design System/i }).waitFor();
  await assertNotesContent(offline, { width: 1280 });
  await assertNotesContent(offline, { width: 390, scale: 1.6 });
  const offlineRange = offline.locator('[data-event-time-comparison] dd').filter({ hasText: /UTC/ });
  await offlineRange.waitFor();
  if (!(await offlineRange.textContent())?.trim()) throw new Error('Offline file export did not mount the event range specimen.');
  if (offlineErrors.length) throw new Error(`Offline file export emitted console errors: ${offlineErrors.join('\n')}`);
  await offline.close();
  console.log('design-system smoke: pass');
} finally { await browser.close(); }
