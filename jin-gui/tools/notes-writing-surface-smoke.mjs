/**
 * Isolated production-bundle workflow for the Notes writing surface.
 *
 * This intentionally owns a fresh browser context so the editor's selection,
 * autosave, dialogs, and compact disclosure cannot inherit state from the
 * broad workspace smoke.
 */
import { chromium } from 'playwright';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const GUI_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DIST_ROOT = join(GUI_ROOT, 'dist');
const ORIGIN = 'http://127.0.0.1:1420';
const ARTIFACT_ROOT = join(GUI_ROOT, '..', '.artifacts', 'playwright-mcp', 'ui-ux-overhaul', 'notes-overhaul', 'notes-writing-surface-failures');
const SUCCESS_ARTIFACT = join(GUI_ROOT, '..', '.artifacts', 'playwright-mcp', 'ui-ux-overhaul', 'notes-overhaul', 'notes-writing-surface-last-run.json');
const MIME = new Map([['.css', 'text/css'], ['.html', 'text/html'], ['.js', 'text/javascript'], ['.svg', 'image/svg+xml'], ['.webp', 'image/webp'], ['.woff', 'font/woff'], ['.woff2', 'font/woff2']]);

await stat(join(DIST_ROOT, 'index.html')).catch(() => { throw new Error('dist/index.html is missing; run `npm run build` first'); });

async function findInstalledHeadlessShell() {
  const configured = chromium.executablePath();
  if (await stat(configured).then(() => true).catch(() => false)) return configured;
  const cacheRoot = process.env.PLAYWRIGHT_BROWSERS_PATH || (process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches', 'ms-playwright') : join(homedir(), '.cache', 'ms-playwright'));
  const candidates = (await readdir(cacheRoot, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('chromium_headless_shell-'))
    .sort((a, b) => b.name.localeCompare(a.name));
  for (const candidate of candidates) for (const platformDir of await readdir(join(cacheRoot, candidate.name), { withFileTypes: true })) {
    const executable = join(cacheRoot, candidate.name, platformDir.name, process.platform === 'win32' ? 'headless_shell.exe' : 'chrome-headless-shell');
    if (await stat(executable).then(() => true).catch(() => false)) return executable;
  }
  throw new Error('Playwright Chromium is not installed; run `npx playwright install chromium`');
}

async function fulfillDist(route) {
  const requestUrl = new URL(route.request().url());
  const relative = requestUrl.pathname === '/' ? 'index.html' : decodeURIComponent(requestUrl.pathname).replace(/^\/+/, '');
  const filePath = normalize(join(DIST_ROOT, relative));
  if (!filePath.startsWith(`${DIST_ROOT}/`) && filePath !== join(DIST_ROOT, 'index.html')) return route.abort('blockedbyclient');
  try { await route.fulfill({ status: 200, contentType: MIME.get(extname(filePath)) ?? 'application/octet-stream', body: await readFile(filePath) }); }
  catch { await route.fulfill({ status: 404, body: 'Not found' }); }
}

async function captureFailure(page, error, consoleErrors) {
  const directory = join(ARTIFACT_ROOT, `${Date.now()}-${process.pid}`);
  await mkdir(directory, { recursive: true });
  const evidence = { error: error instanceof Error ? error.stack ?? error.message : String(error), url: page.url(), consoleErrors, visibleControls: [] };
  try { await page.screenshot({ path: join(directory, 'failure.png'), fullPage: true }); } catch (captureError) { evidence.screenshotError = String(captureError); }
  try { evidence.visibleControls = await page.locator('button:visible, summary:visible, input:visible, [role="button"]:visible').evaluateAll((elements) => elements.map((element) => ({ name: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '', tag: element.tagName.toLowerCase() })).filter(({ name }) => name)); } catch (captureError) { evidence.controlError = String(captureError); }
  await writeFile(join(directory, 'failure.json'), `${JSON.stringify(evidence, null, 2)}\n`);
}

async function openFixtureNote(page) {
  await navigateTo(page, 'Notes');
  const back = page.locator('.notes-detail-pane .browse-back-btn');
  if (await back.isVisible()) await back.click();
  const row = page.locator('.browse-row__inner[data-note-id="n1"]');
  await row.waitFor({ state: 'visible' });
  await row.click();
  const editor = page.locator('.notes-detail-pane .cm-content[contenteditable="true"]');
  await editor.waitFor({ state: 'visible' });
  return editor;
}

async function navigateTo(page, name) {
  await page.waitForFunction(() => {
    const shell = document.querySelector('.jin-shell');
    const expected = window.innerWidth < 960 || document.documentElement.dataset.textScale === 'accessibility' ? 'drawer' : 'desktop';
    return shell?.dataset.navPresentation === expected;
  });
  const shell = page.locator('.jin-shell');
  if (await shell.getAttribute('data-nav-presentation') === 'drawer' && await shell.getAttribute('data-nav-visible') !== 'true') {
    await page.getByRole('button', { name: 'Show navigation', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.jin-shell')?.dataset.navVisible === 'true');
  }
  const link = page.getByRole('navigation', { name: 'Application navigation', exact: true }).getByRole('link', { name, exact: true });
  await link.waitFor({ state: 'visible' });
  await link.click();
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => {
    const toolbar = document.querySelector('.notes-detail-pane .cm-toolbar');
    const panel = document.querySelector('.cm-toolbar__more[open] .cm-toolbar__more-panel');
    return {
      documentClient: document.documentElement.clientWidth,
      documentScroll: document.documentElement.scrollWidth,
      viewportHeight: window.innerHeight,
      toolbarClient: toolbar?.clientWidth ?? 0,
      toolbarScroll: toolbar?.scrollWidth ?? 0,
      panel: panel ? (() => { const rect = panel.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }; })() : null,
    };
  });
  const toolbarOverflow = await page.locator('.notes-detail-pane .cm-toolbar').evaluate((toolbar) => getComputedStyle(toolbar).overflowX);
  if (metrics.documentScroll > metrics.documentClient + 1 || ['auto', 'scroll'].includes(toolbarOverflow)) throw new Error(`${label} overflowed the writing surface: ${JSON.stringify(metrics)}`);
  if (metrics.panel && (metrics.panel.left < -1 || metrics.panel.right > metrics.documentClient + 1 || metrics.panel.top < -1 || metrics.panel.bottom > metrics.viewportHeight + 1)) throw new Error(`${label} placed More outside the viewport: ${JSON.stringify(metrics)}`);
}

async function verifyNotesContentParity(page) {
  const body = page.locator('.notes-detail-pane .note-detail__body');
  const editor = page.locator('.notes-detail-pane .cm-content[contenteditable="true"]');
  const original = await body.evaluate((element) => element._cmHandle?.getDoc());
  const specimen = '# Parity heading\n\n> A calm note should read the same everywhere.\n\n`inline code`\n\n#### Four\n\n##### Five\n\n###### Six\n\n```ts\nconst note = true;\n```';
  await body.evaluate((element, source) => element._cmHandle?.setDoc(source), specimen);
  await body.evaluate((element) => element._cmHandle?.flush());

  const edit = await editor.evaluate(() => {
    const heading = [...document.querySelectorAll('.cm-content .cm-line span')]
      .find((element) => element.textContent?.includes('Parity heading'));
    const quote = document.querySelector('.cm-content .cm-blockquote-line');
    const inlineCode = document.querySelector('.cm-content .cm-inline-code');
    if (!heading || !quote || !inlineCode) throw new Error('Notes parity fixture did not render in Edit mode');
    const headingStyle = getComputedStyle(heading);
    const quoteStyle = getComputedStyle(quote);
    const codeStyle = getComputedStyle(inlineCode);
    const lowerHeadings = ['Four', 'Five', 'Six'].map((label) => {
      const element = [...document.querySelectorAll('.cm-content .cm-line span')]
        .find((candidate) => candidate.textContent?.includes(label));
      if (!element) throw new Error(`Missing ${label} in Edit parity fixture`);
      const style = getComputedStyle(element);
      return { size: style.fontSize, line: style.lineHeight };
    });
    return {
      headingSize: headingStyle.fontSize,
      headingLine: headingStyle.lineHeight,
      quoteColor: quoteStyle.color,
      codeSize: codeStyle.fontSize,
      codeWash: codeStyle.backgroundColor,
      lowerHeadings,
    };
  });

  await page.getByRole('button', { name: 'Switch to reading mode', exact: true }).click();
  const read = await page.getByRole('region', { name: 'Reading view', exact: true }).evaluate((region) => {
    const heading = region.querySelector('h1');
    const quote = region.querySelector('blockquote');
    const inlineCode = region.querySelector(':not(pre) > code');
    const pre = region.querySelector('pre');
    if (!heading || !quote || !inlineCode || !pre) throw new Error('Notes parity fixture did not render in Read mode');
    const headingStyle = getComputedStyle(heading);
    const quoteStyle = getComputedStyle(quote);
    const lowerHeadings = ['h4', 'h5', 'h6'].map((selector) => {
      const element = region.querySelector(selector);
      if (!element) throw new Error(`Missing ${selector} in Read parity fixture`);
      const style = getComputedStyle(element);
      return { size: style.fontSize, line: style.lineHeight };
    });
    return {
      headingSize: headingStyle.fontSize,
      headingLine: headingStyle.lineHeight,
      quoteColor: quoteStyle.color,
      quoteRule: quoteStyle.borderInlineStartWidth,
      codeSize: getComputedStyle(inlineCode).fontSize,
      codeWash: getComputedStyle(inlineCode).backgroundColor,
      lowerHeadings,
      codeFocusable: pre.tabIndex >= 0,
    };
  });
  if (edit.headingSize !== read.headingSize || edit.headingLine !== read.headingLine
    || edit.quoteColor !== read.quoteColor || edit.codeSize !== read.codeSize || edit.codeWash !== read.codeWash
    || JSON.stringify(edit.lowerHeadings) !== JSON.stringify(read.lowerHeadings)
    || read.quoteRule === '0px' || !read.codeFocusable) {
    throw new Error(`Notes Content v1 parity failed: ${JSON.stringify({ edit, read })}`);
  }
  await page.getByRole('button', { name: 'Switch to edit mode', exact: true }).click();
  await body.evaluate((element, source) => element._cmHandle?.setDoc(source), original);
  await body.evaluate((element) => element._cmHandle?.flush());
}

async function verifyTableAlignmentParity(page) {
  const body = page.locator('.notes-detail-pane .note-detail__body');
  const original = await body.evaluate((element) => element._cmHandle?.getDoc());
  const specimen = 'Table preview:\n\n| Item | Amount |\n| :--- | ---: |\n| Tea | 42 |';
  await body.evaluate((element, source) => {
    element._cmHandle?.setDoc(source);
    element._cmHandle?.getView().dispatch({ selection: { anchor: 0 } });
  }, specimen);
  await body.evaluate((element) => element._cmHandle?.flush());
  const editCell = page.locator('.cm-table-widget td[align="right"]').first();
  await editCell.waitFor({ state: 'visible' });
  if (await editCell.evaluate((cell) => getComputedStyle(cell).textAlign) !== 'right') {
    throw new Error('Edit table preview did not preserve right-aligned GFM column');
  }
  await page.getByRole('button', { name: 'Switch to reading mode', exact: true }).click();
  const readCell = page.getByRole('region', { name: 'Reading view', exact: true }).locator('td[align="right"]').first();
  await readCell.waitFor({ state: 'visible' });
  if (await readCell.evaluate((cell) => getComputedStyle(cell).textAlign) !== 'right') {
    throw new Error('Read table did not preserve right-aligned GFM column');
  }
  await page.getByRole('button', { name: 'Switch to edit mode', exact: true }).click();
  await body.evaluate((element, source) => element._cmHandle?.setDoc(source), original);
  await body.evaluate((element) => element._cmHandle?.flush());
}

async function verifyNotesContentDetails(page) {
  const body = page.locator('.notes-detail-pane .note-detail__body');
  const original = await body.evaluate((element) => element._cmHandle?.getDoc());
  // The list and Markdown table below account for 24 lexical source tokens,
  // leaving this base at 133 so the real footer reports the regression value:
  // exactly 157 words.
  const words = Array.from({ length: 133 }, () => 'word').join(' ');
  const specimen = `${words}\n\n- Active item\n  - Nested item\n- Quiet item\n\n| Item | Amount |\n| :--- | ---: |\n| Tea | 42 |`;
  await body.evaluate((element, source) => {
    element._cmHandle?.setDoc(source);
    element._cmHandle?.getView().dispatch({ selection: { anchor: source.indexOf('- Active item') } });
  }, specimen);
  await body.evaluate((element) => element._cmHandle?.flush());

  const stats = await page.locator('.cm-footer__stats > summary').evaluate((summary) => {
    const label = summary.querySelector('.cm-footer__stats-label');
    const chevron = summary.querySelector('.jin-chevron');
    const summaryStyle = getComputedStyle(summary);
    const labelStyle = label ? getComputedStyle(label) : null;
    const rect = summary.getBoundingClientRect();
    const labelRange = document.createRange();
    if (label) labelRange.selectNodeContents(label);
    return {
      text: label?.textContent?.trim(),
      hasChevron: Boolean(chevron),
      lineHeight: Number.parseFloat(summaryStyle.lineHeight),
      height: rect.height,
      whiteSpace: summaryStyle.whiteSpace,
      labelWhiteSpace: labelStyle?.whiteSpace,
      labelLines: label ? labelRange.getClientRects().length : 0,
    };
  });
  if (stats.text !== '157 words' || !stats.hasChevron || stats.whiteSpace !== 'nowrap'
    || stats.labelWhiteSpace !== 'nowrap' || stats.labelLines !== 1 || stats.height > stats.lineHeight + 8) {
    throw new Error(`Document statistics did not stay compact: ${JSON.stringify(stats)}`);
  }

  await page.locator('.cm-bullet-glyph').first().waitFor({ state: 'visible' });
  const list = await page.locator('.notes-detail-pane .cm-content[contenteditable="true"]').evaluate((content) => {
    const activeMarker = content.querySelector('.cm-list-marker--active');
    const activeLine = content.querySelector('.cm-list-line--active');
    const glyph = content.querySelector('.cm-bullet-glyph');
    if (!activeMarker || !activeLine || !glyph) return null;
    const glyphStyle = getComputedStyle(glyph);
    return {
      rawSourceVisible: content.textContent?.includes('- Active item'),
      markerColor: getComputedStyle(activeMarker).color,
      lineCue: getComputedStyle(activeLine).backgroundImage,
      glyphSize: Number.parseFloat(glyphStyle.fontSize),
      glyphWeight: Number.parseFloat(glyphStyle.fontWeight),
    };
  });
  if (!list || !list.rawSourceVisible || list.lineCue === 'none' || list.glyphSize <= 18 || list.glyphWeight < 700) {
    throw new Error(`List source or marker treatment regressed: ${JSON.stringify(list)}`);
  }

  const table = await page.locator('.cm-table-widget').evaluate((widget) => {
    const header = widget.querySelector('th');
    const cell = widget.querySelector('td');
    if (!header || !cell) return null;
    const widgetStyle = getComputedStyle(widget);
    const headerStyle = getComputedStyle(header);
    const cellStyle = getComputedStyle(cell);
    return {
      radius: widgetStyle.borderRadius,
      edge: widgetStyle.borderTopWidth,
      headerWash: headerStyle.backgroundColor,
      rowHairline: headerStyle.borderBottomWidth,
      finalRowEdge: cellStyle.borderBottomWidth,
      cellInset: cellStyle.paddingInlineStart,
    };
  });
  if (!table || table.radius === '0px' || table.edge === '0px' || table.headerWash === 'rgba(0, 0, 0, 0)'
    || table.rowHairline === '0px' || table.finalRowEdge !== '0px' || table.cellInset === '0px') {
    throw new Error(`Jin table refinement did not render: ${JSON.stringify(table)}`);
  }

  await body.evaluate((element, source) => element._cmHandle?.setDoc(source), original);
  await body.evaluate((element) => element._cmHandle?.flush());
}

async function verifyEditorWorkflow(page) {
  const editor = await openFixtureNote(page);
  const readDoc = () => page.locator('.notes-detail-pane .note-detail__body').evaluate((body) => {
    const handle = body._cmHandle;
    if (!handle) throw new Error('Notes editor handle is unavailable');
    return handle.getDoc();
  });
  const original = await readDoc();
  await verifyNotesContentParity(page);
  await verifyTableAlignmentParity(page);
  await verifyNotesContentDetails(page);
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await editor.click();
  await page.keyboard.press(`${modifier}+A`);
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await page.waitForFunction((before) => {
    const body = document.querySelector('.notes-detail-pane .note-detail__body');
    const status = document.querySelector('.cm-toolbar__status[data-save-state="saved"]');
    return Boolean(status && body?._cmHandle?.getDoc() !== before);
  }, original);
  if (!(await readDoc()).includes('**')) throw new Error('Bold did not apply to the actual keyboard selection');
  await editor.press(`${modifier}+z`);
  await page.waitForFunction((expected) => document.querySelector('.notes-detail-pane .note-detail__body')?._cmHandle?.getDoc() === expected, original);
  if (await readDoc() !== original) throw new Error('Undo did not restore the authoritative Markdown body');

  await page.getByRole('button', { name: 'Switch to reading mode', exact: true }).click();
  const reading = page.getByRole('region', { name: 'Reading view', exact: true });
  await reading.waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Switch to edit mode', exact: true }).click();
  await editor.waitFor({ state: 'visible' });

  await page.getByRole('button', { name: 'Insert link', exact: true }).click();
  const linkDialog = page.getByRole('dialog', { name: 'Insert web link', exact: true });
  await linkDialog.waitFor({ state: 'visible' });
  await linkDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await linkDialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement === document.querySelector('.notes-detail-pane [aria-label="Insert link"]'));

  // History and tags are intentionally grouped in the current Note actions
  // disclosure. Open the named summary rather than looking for hidden actions.
  const noteActions = page.locator('.notes-detail__action-menu');
  const noteActionsSummary = noteActions.locator('summary[aria-label="Note actions"]');
  await noteActionsSummary.click();
  const historyTrigger = noteActions.getByRole('button', { name: 'Review note history', exact: true });
  await historyTrigger.waitFor({ state: 'visible' });
  await historyTrigger.click();
  const history = page.getByRole('dialog', { name: 'Note history', exact: true });
  await history.getByRole('button', { name: 'Revision 1', exact: true }).click();
  await history.locator('.notes-history__preview h1').first().waitFor({ state: 'visible' });
  await history.locator('.notes-history__status[data-preview-ready="true"]').waitFor({ state: 'visible' });
  await history.locator('.notes-history__footer-close').click();
  await history.waitFor({ state: 'hidden' });
  if (!(await noteActionsSummary.evaluate((element) => element === document.activeElement))) throw new Error('History close did not restore focus to the visible Note actions summary');

  await noteActionsSummary.click();
  const tagsTrigger = noteActions.getByRole('button', { name: /Manage tags/ });
  await tagsTrigger.waitFor({ state: 'visible' });
  await tagsTrigger.click();
  const tags = page.locator('.note-detail__tags.is-floating');
  // Adding a tag starts in the app-owned named text field; the adjacent
  // button is intentionally labelled "Add", not "Add tag".
  await tags.getByRole('textbox', { name: 'Add tag', exact: true }).waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await tags.waitFor({ state: 'hidden' });
  if (!(await tagsTrigger.evaluate((element) => element === document.activeElement))) throw new Error('Tags Escape did not restore focus to its trigger');

  // Slash commands are a real keyboard flow, not only a completion-source unit test.
  await editor.click();
  await page.keyboard.press(`${modifier}+A`);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('/che');
  const checklist = page.getByRole('option', { name: /Checklist/ }).first();
  await checklist.waitFor({ state: 'visible' });
  await page.keyboard.press('Enter');
  if (await readDoc() !== '- [ ] ') throw new Error('Slash Checklist did not replace /che exactly once');
  await page.keyboard.press(`${modifier}+z`);
  if (await readDoc() !== '/che') throw new Error('Slash Checklist undo did not restore /che');
  await page.keyboard.press('Escape');
  if (await readDoc() !== '/che') throw new Error('Slash Escape changed literal Markdown');
  await page.evaluate((source) => {
    const body = document.querySelector('.notes-detail-pane .note-detail__body');
    body?._cmHandle?.setDoc(source);
  }, original);
  await page.evaluate(() => document.querySelector('.notes-detail-pane .note-detail__body')?._cmHandle?.flush());

  const writing = page.locator('.cm-footer__menu--writing');
  await writing.locator('summary').click();
  await writing.getByRole('button', { name: 'Sans serif', exact: true }).click();
  if (await page.locator('.note-detail__body').getAttribute('data-writing-appearance') !== 'sans') throw new Error('Writing settings did not apply sans typeface');
  await writing.getByRole('button', { name: 'Wide', exact: true }).click();
  if (await page.locator('.note-detail__body').getAttribute('data-writing-width') !== 'wide') throw new Error('Writing settings did not apply wide line width');
  await writing.getByRole('button', { name: 'Serif', exact: true }).click();
  await writing.getByRole('button', { name: 'Comfortable', exact: true }).click();
  await writing.locator('summary').click();

  await page.evaluate(() => {
    const body = document.querySelector('.notes-detail-pane .note-detail__body');
    body?._cmHandle?.setDoc('# Repeat\n\n## Repeat');
  });
  const outline = page.locator('.cm-footer__menu--outline');
  await outline.locator('summary').click();
  await outline.getByRole('button', { name: 'Repeat', exact: true }).nth(1).click();
  if (!(await editor.evaluate((element) => element === document.activeElement))) throw new Error('Edit Outline did not return focus to the editor');
  await page.getByRole('button', { name: 'Switch to reading mode', exact: true }).click();
  await page.getByRole('region', { name: 'Reading view', exact: true }).waitFor({ state: 'visible' });
  await outline.locator('summary').click();
  await outline.getByRole('button', { name: 'Repeat', exact: true }).nth(1).click();
  const secondHeading = page.getByRole('region', { name: 'Reading view', exact: true }).locator('h2').first();
  if (!(await secondHeading.evaluate((element) => element === document.activeElement))) throw new Error('Read Outline did not focus its selected heading');
  if (await writing.getByRole('button', { name: 'Focus mode', exact: true }).isVisible()) throw new Error('Writing modes remained visible in Read mode');
  await page.getByRole('button', { name: 'Switch to edit mode', exact: true }).click();
  await page.evaluate((source) => {
    const body = document.querySelector('.notes-detail-pane .note-detail__body');
    body?._cmHandle?.setDoc(source);
  }, original);
  await writing.locator('summary').click();
  await writing.getByRole('button', { name: 'Sans serif', exact: true }).click();
  await writing.getByRole('button', { name: 'Wide', exact: true }).click();
  await writing.locator('summary').click();

  await page.locator('.notes-detail-pane .browse-back-btn').click();
  await page.locator('.browse-row__inner[data-note-id="n1"]').waitFor({ state: 'visible' });
  await openFixtureNote(page);
  if (await readDoc() !== original) throw new Error('Undo-restored Markdown did not persist after closing and reopening the note');
  const reopenedBody = page.locator('.note-detail__body');
  if (await reopenedBody.getAttribute('data-writing-appearance') !== 'sans' || await reopenedBody.getAttribute('data-writing-width') !== 'wide') throw new Error('Writing preferences did not persist across the editor remount');
  const reopenedWriting = page.locator('.cm-footer__menu--writing');
  await reopenedWriting.locator('summary').click();
  await reopenedWriting.getByRole('button', { name: 'Serif', exact: true }).click();
  await reopenedWriting.getByRole('button', { name: 'Comfortable', exact: true }).click();
  await reopenedWriting.locator('summary').click();
}

/**
 * Exercises the real pointer path for a rendered link card. This caught two
 * regressions that a direct DOM click could not: CodeMirror remounting a card
 * before the preview handler ran, and an outer grid reducing its copy to the
 * thumbnail column.
 */
async function verifyLinkPreviewCards(page) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixtureNote(page);
  const body = page.locator('.notes-detail-pane .note-detail__body');
  // Keep the initial caret on ordinary prose. The card itself is inactive and
  // this document contains exactly one card marker, so the interaction check
  // can assert the affected occurrence without confusing a Maps embed marker.
  const markdown = 'Writing notes first.\n\n[Claude](https://claude.com/pricing "jin-card")';
  await body.evaluate((element, source) => {
    element._cmHandle?.setDoc(source);
    element._cmHandle?.getView().dispatch({ selection: { anchor: 0 } });
    element._cmHandle?.flush();
  }, markdown);

  const claude = page.locator('.cm-link-card-widget').filter({ hasText: 'Claude' });
  await claude.waitFor({ state: 'visible' });
  if (await claude.count() !== 1) throw new Error(`Expected one Claude link card, found ${await claude.count()}`);
  const copy = claude.locator('.jin-link-card__copy');
  const title = copy.locator('strong');
  const domain = copy.locator('> span');
  await title.waitFor({ state: 'visible' });
  await domain.waitFor({ state: 'visible' });
  const initialGeometry = await claude.evaluate((card) => {
    const copy = card.querySelector('.jin-link-card__copy');
    const title = copy?.querySelector('strong');
    const domain = copy?.querySelector(':scope > span');
    const cardBox = card.getBoundingClientRect();
    const copyBox = copy?.getBoundingClientRect();
    return {
      cardWidth: cardBox.width,
      copyWidth: copyBox?.width ?? 0,
      title: title?.textContent?.trim() ?? '',
      domain: domain?.textContent?.trim() ?? '',
    };
  });
  if (!initialGeometry.title || !initialGeometry.domain || initialGeometry.copyWidth < 100 || initialGeometry.copyWidth < initialGeometry.cardWidth * 0.45) {
    throw new Error(`Link card copy is not readable: ${JSON.stringify(initialGeometry)}`);
  }

  const options = claude.locator('.cm-link-card-widget__controls > summary');
  await options.focus();
  await options.press('Enter');
  const menu = claude.locator('.cm-link-card-widget__controls[open] .cm-note-content-controls__actions');
  await menu.waitFor({ state: 'visible' });
  const sourceAfterKeyboardOpen = await body.evaluate((element) => element._cmHandle?.getDoc());
  if (sourceAfterKeyboardOpen !== markdown) throw new Error(`Keyboard-opening link options changed note Markdown: ${sourceAfterKeyboardOpen}`);
  const menuGeometry = await menu.evaluate((element) => {
    const popup = element.getBoundingClientRect();
    const card = element.closest('.cm-link-card-widget')?.getBoundingClientRect();
    const copy = element.closest('.cm-link-card-widget')?.querySelector('.jin-link-card__copy')?.getBoundingClientRect();
    return { popup, card, copy };
  });
  if (!menuGeometry.card || !menuGeometry.copy || menuGeometry.copy.width < initialGeometry.copyWidth - 1) {
    throw new Error(`Opening link-card Options compressed its copy: ${JSON.stringify(menuGeometry)}`);
  }
  const showInline = menu.getByRole('button', { name: 'Show inline', exact: true });
  await showInline.click();
  await page.waitForFunction(() => {
    const body = document.querySelector('.notes-detail-pane .note-detail__body');
    return typeof body?._cmHandle?.getDoc === 'function' && !body._cmHandle.getDoc().includes('jin-card');
  });
  const raw = await body.evaluate((element) => element._cmHandle?.getDoc());
  if (!raw.includes('[Claude](https://claude.com/pricing)')) throw new Error(`Show inline did not remove the card marker: ${raw}`);

  await body.evaluate((element, source) => {
    element._cmHandle?.setDoc(source);
    element._cmHandle?.flush();
  }, markdown);
  await claude.waitFor({ state: 'visible' });
  await options.focus();
  await options.press('Enter');
  await menu.waitFor({ state: 'visible' });
  await options.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.cm-link-card-widget__controls')?.open);
  await options.press('Enter');
  await menu.waitFor({ state: 'visible' });
  const sourceAfterKeyboardReopen = await body.evaluate((element) => element._cmHandle?.getDoc());
  if (sourceAfterKeyboardReopen !== markdown) throw new Error(`Keyboard-reopening link options changed note Markdown: ${sourceAfterKeyboardReopen}`);
  await options.press('Escape');
  const preview = claude.getByRole('button', { name: 'Load preview', exact: true });
  await preview.click();
  await page.waitForFunction(() => {
    const card = document.querySelector('.cm-link-card-widget');
    const image = card?.querySelector('.jin-link-card__thumbnail');
    const title = card?.querySelector('.jin-link-card__copy strong')?.textContent?.trim();
    return Boolean(image && !image.hidden && image.getAttribute('src')?.startsWith('data:image/png;base64,')) && title === 'Claude pricing';
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (await preview.isVisible()) throw new Error('Loaded page preview kept its redundant Load preview action');
  const compact = await claude.evaluate((card) => {
    const face = card.querySelector('.jin-link-card__face');
    const image = card.querySelector('.jin-link-card__thumbnail')?.getBoundingClientRect();
    const copy = card.querySelector('.jin-link-card__copy')?.getBoundingClientRect();
    const options = card.querySelector('.cm-link-card-widget__controls > summary')?.getBoundingClientRect();
    const cardBox = card.getBoundingClientRect();
    return {
      image,
      copy,
      options,
      card: cardBox,
      faceClass: face?.className,
      faceColumns: face ? getComputedStyle(face).gridTemplateColumns : '',
      faceGap: face ? getComputedStyle(face).gap : '',
      faceAnimation: face ? getComputedStyle(face).animationName : '',
      faceTransition: face ? getComputedStyle(face).transitionProperty : '',
      faceRules: face ? [...document.styleSheets].flatMap(sheet => {
        try {
          return [...sheet.cssRules]
            .filter(rule => rule.selectorText && rule.style?.gridTemplateColumns && face.matches(rule.selectorText))
            .map(rule => ({ selector: rule.selectorText, columns: rule.style.gridTemplateColumns }));
        } catch {
          return [];
        }
      }) : [],
      optionsName: card.querySelector('.cm-link-card-widget__controls > summary')?.getAttribute('aria-label'),
    };
  });
  if (!compact.image || !compact.copy || !compact.options
    || compact.image.width < 64 || compact.image.width > 84
    || compact.image.height < 48 || compact.image.height > 68
    || compact.card.height > 104
    || compact.image.right > compact.copy.left + 1
    || compact.options.left < compact.copy.right - 1
    || compact.options.right > compact.card.right + 1
    || compact.optionsName !== 'Options') {
    throw new Error(`Compact link-card row is invalid: ${JSON.stringify(compact)}`);
  }

  await page.getByRole('button', { name: 'Switch to reading mode', exact: true }).click();
  const readingCard = page.getByRole('region', { name: 'Reading view', exact: true }).locator('.jin-link-card-wrap').filter({ hasText: 'Claude pricing' });
  await readingCard.waitFor({ state: 'visible' });
  const readingCompact = await readingCard.evaluate((wrap) => {
    const card = wrap.querySelector('.jin-link-card')?.getBoundingClientRect();
    const image = wrap.querySelector('.jin-link-card__thumbnail')?.getBoundingClientRect();
    const copy = wrap.querySelector('.jin-link-card__copy')?.getBoundingClientRect();
    return { card, image, copy };
  });
  if (!readingCompact.card || !readingCompact.image || !readingCompact.copy
    || readingCompact.image.width < 64 || readingCompact.image.width > 84
    || readingCompact.image.height < 48 || readingCompact.image.height > 68
    || readingCompact.card.height > 104
    || readingCompact.image.right > readingCompact.copy.left + 1) {
    throw new Error(`Reading view lost the compact link-card row: ${JSON.stringify(readingCompact)}`);
  }
  await page.getByRole('button', { name: 'Switch to edit mode', exact: true }).click();
  await claude.waitFor({ state: 'visible' });

  const directMap = 'Writing notes first.\n\n[Museum](https://www.google.com/maps/place/SAKA+Museum/@-8.7895889,115.1431983,17z "jin-card")';
  await body.evaluate((element, source) => {
    element._cmHandle?.setDoc(source);
    element._cmHandle?.flush();
  }, directMap);
  const sourceMap = page.locator('.cm-source-embed-widget');
  await sourceMap.waitFor({ state: 'visible' });
  const loadMap = sourceMap.getByRole('button', { name: /(?:Load map|Carregar mapa): Google Maps location/ });
  await loadMap.click();
  const mapState = await sourceMap.evaluate((widget) => {
    const frame = widget.querySelector('iframe');
    const reload = widget.querySelector('.cm-source-embed-widget__load');
    const original = widget.querySelector('[data-cm-link-open]');
    return {
      frames: widget.querySelectorAll('iframe').length,
      loading: frame?.getAttribute('loading'),
      reloadName: reload?.getAttribute('aria-label'),
      originalName: original?.getAttribute('aria-label'),
    };
  });
  if (mapState.frames !== 1 || mapState.loading !== 'eager' || mapState.reloadName !== 'Reload map: Google Maps location' || mapState.originalName !== 'Open in Google Maps') {
    throw new Error(`Canonical Maps preview does not retain eager reload and original-link controls: ${JSON.stringify(mapState)}`);
  }
  const reloadMap = sourceMap.getByRole('button', { name: /(?:Reload map|Recarregar mapa)/ });
  await reloadMap.click();
  if (await sourceMap.locator('iframe').count() !== 1) throw new Error('Reloading the canonical Maps preview retained an obsolete frame');

  await body.evaluate((element, source) => {
    element._cmHandle?.setDoc(source);
    element._cmHandle?.getView().dispatch({ selection: { anchor: 0 } });
    element._cmHandle?.flush();
  }, markdown);
  await claude.waitFor({ state: 'visible' });
  await page.setViewportSize({ width: 390, height: 844 });
  await claude.waitFor({ state: 'visible' });
  await options.click();
  await menu.waitFor({ state: 'visible' });
  const narrow = await menu.evaluate((element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    const image = element.closest('.cm-link-card-widget')?.querySelector('.jin-link-card__thumbnail')?.getBoundingClientRect();
    const card = element.closest('.cm-link-card-widget')?.getBoundingClientRect();
    const copy = element.closest('.cm-link-card-widget')?.querySelector('.jin-link-card__copy')?.getBoundingClientRect();
    return { left, right, top, bottom, imageWidth: image?.width ?? 0, cardHeight: card?.height ?? 0, copyWidth: copy?.width ?? 0, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight };
  });
  if (narrow.left < -1 || narrow.right > narrow.viewportWidth + 1 || narrow.top < -1 || narrow.bottom > narrow.viewportHeight + 1
    || narrow.imageWidth < 64 || narrow.imageWidth > 84 || narrow.cardHeight > 104 || narrow.copyWidth < 100) {
    throw new Error(`Narrow link-card menu or copy escaped the writing surface: ${JSON.stringify(narrow)}`);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function verifyCustomMapTitles(page) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixtureNote(page);
  await page.evaluate(() => { document.documentElement.lang = 'pt-BR'; });
  const body = page.locator('.notes-detail-pane .note-detail__body');
  const editor = body.locator('.cm-content[contenteditable="true"]');
  const readDoc = () => body.evaluate((element) => element._cmHandle?.getDoc());
  const writeDoc = async (source) => {
    await body.evaluate((element, value) => {
      element._cmHandle?.setDoc(value);
      element._cmHandle?.flush();
    }, source);
  };
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  // CodeMirror uses Cmd-Shift-Z on macOS and Ctrl-Y on Linux and Windows.
  const redoShortcut = process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y';
  const shortMapUrl = 'https://maps.app.goo.gl/ZtCHxJ5qVp6dnEDM6';
  const original = `Mapas favoritos.\n\n[Google Maps location](${shortMapUrl} "jin-card")\n\n[Google Maps location](${shortMapUrl} "jin-card")`;
  await writeDoc(original);

  const cards = page.locator('.cm-link-card-widget');
  await cards.first().waitFor({ state: 'visible' });
  if (await cards.count() !== 2) throw new Error(`Expected two independent map cards, found ${await cards.count()}`);
  const first = cards.nth(0);
  const firstOptions = first.locator('.cm-link-card-widget__controls > summary');
  await firstOptions.focus();
  await firstOptions.press('Enter');
  const firstMenu = first.locator('.cm-link-card-widget__controls[open] .cm-note-content-controls__actions');
  await firstMenu.waitFor({ state: 'visible' });
  const rename = firstMenu.getByRole('button', { name: 'Renomear título', exact: true });
  await rename.click();
  const titleInput = first.locator('.cm-note-title-editor').getByRole('textbox', { name: 'Título', exact: true });
  await titleInput.fill('Mudança cancelada');
  await titleInput.press('Escape');
  if (await readDoc() !== original) throw new Error('Escape changed the map title source');
  if (!(await rename.evaluate(element => element === document.activeElement))) throw new Error('Escape did not return focus to Renomear título');

  await rename.click();
  await first.locator('.cm-note-title-editor').getByRole('textbox', { name: 'Título', exact: true }).fill('Parque Ibirapuera');
  await first.locator('.cm-note-title-editor').getByRole('textbox', { name: 'Título', exact: true }).press('Enter');
  await page.waitForFunction(() => document.querySelector('.notes-detail-pane .note-detail__body')?._cmHandle?.getDoc().includes('[Parque Ibirapuera]'));
  const customSource = await readDoc();
  if (!customSource.includes(`[Parque Ibirapuera](${shortMapUrl} "jin-card | jin-title")`)) {
    throw new Error(`Custom map title did not persist as occurrence metadata: ${customSource}`);
  }
  if ((customSource.match(/Parque Ibirapuera/g) ?? []).length !== 1 || (customSource.match(/Google Maps location/g) ?? []).length !== 1) {
    throw new Error(`Renaming one map changed another occurrence: ${customSource}`);
  }

  await editor.focus();
  await page.keyboard.press(`${modifier}+z`);
  const afterUndo = await readDoc();
  if (afterUndo !== original) throw new Error(`One undo did not restore the pre-rename source: ${afterUndo}`);
  await page.keyboard.press(redoShortcut);
  const afterRedo = await readDoc();
  if (afterRedo !== customSource) throw new Error(`Redo did not restore the custom title source: ${afterRedo}`);

  await cards.first().waitFor({ state: 'visible' });
  const loadShortMap = cards.first().getByRole('button', { name: 'Carregar mapa', exact: true });
  const mapActionPresentation = await loadShortMap.evaluate((button) => ({
    icon: Boolean(button.querySelector('svg[aria-hidden="true"]')),
    label: button.querySelector('span')?.textContent?.trim(),
    height: button.getBoundingClientRect().height,
    focusable: button.tabIndex >= 0,
  }));
  if (!mapActionPresentation.icon || mapActionPresentation.label !== 'Carregar mapa' || mapActionPresentation.height < 28 || !mapActionPresentation.focusable) {
    throw new Error(`Map action lost its glyph, label, or usable geometry: ${JSON.stringify(mapActionPresentation)}`);
  }
  const beforeKeyboardLoad = await readDoc();
  await loadShortMap.focus();
  await loadShortMap.press('Enter');
  await cards.first().getByRole('button', { name: 'Recarregar mapa', exact: true }).waitFor({ state: 'visible' });
  if (await readDoc() !== beforeKeyboardLoad) throw new Error('Keyboard-loading a short map changed note Markdown');
  if (await cards.first().locator('iframe').count() !== 1) throw new Error('Short map did not create exactly one iframe');
  if ((await cards.first().locator('.jin-link-card__copy strong').textContent())?.trim() !== 'Parque Ibirapuera') {
    throw new Error('Preview metadata replaced the custom short-map title');
  }
  if ((await cards.nth(1).locator('.jin-link-card__copy strong').textContent())?.trim() !== 'Google Maps location') {
    throw new Error('Custom title leaked to another map occurrence');
  }

  await writeDoc(customSource);
  await cards.first().waitFor({ state: 'visible' });
  if ((await cards.first().locator('.jin-link-card__copy strong').textContent())?.trim() !== 'Parque Ibirapuera') {
    throw new Error('Custom map title did not survive an editor remount');
  }
  const editMapMetrics = async () => cards.first().evaluate((card) => {
    const action = card.querySelector(':scope > .cm-link-card-widget__preview-action.jin-map-action');
    const copy = card.querySelector('.jin-link-card__copy');
    const box = (element) => {
      if (!element) return null;
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    return {
      card: box(card), action: box(action), copy: box(copy),
      frames: card.querySelectorAll('iframe').length,
      border: Number.parseFloat(getComputedStyle(card).borderTopWidth),
      display: getComputedStyle(card).display,
    };
  });
  const assertEditMapUnchanged = (metrics, label, baseline = null) => {
    if (!metrics.card || !metrics.action || !metrics.copy || metrics.frames !== 0 || metrics.border < 0.5
      || metrics.action.left < metrics.card.left - 1 || metrics.action.right > metrics.card.right + 1
      || (baseline && (Math.abs((metrics.action.left - metrics.card.left) - (baseline.action.left - baseline.card.left)) > 2
        || Math.abs((metrics.copy.left - metrics.card.left) - (baseline.copy.left - baseline.card.left)) > 2
        || Math.abs(metrics.action.width - baseline.action.width) > 2))) {
      throw new Error(`${label} Edit map card changed while fixing Reading mode: ${JSON.stringify(metrics)}`);
    }
  };
  const initialEditMapMetrics = await editMapMetrics();
  assertEditMapUnchanged(initialEditMapMetrics, 'Initial');
  await page.getByRole('button', { name: 'Switch to reading mode', exact: true }).click();
  const reading = page.getByRole('region', { name: 'Reading view', exact: true });
  await reading.waitFor({ state: 'visible' });
  if (!(await reading.getByText('Parque Ibirapuera', { exact: true }).isVisible())) throw new Error('Reading mode lost the custom short-map title');
  const readShortSurface = reading.locator('.jin-link-card-wrap').filter({ hasText: 'Parque Ibirapuera' }).first();
  const unloadedSurfaceMetrics = async (surfaceLocator) => surfaceLocator.evaluate(async (surface) => {
    for (let frame = 0; frame < 60; frame += 1) {
      const surfaceBox = surface.getBoundingClientRect();
      const actionBox = surface.querySelector(':scope > .jin-link-card__preview-action.jin-map-action')?.getBoundingClientRect();
      const identityBox = surface.querySelector(':scope > .jin-link-card .jin-link-card__identity')?.getBoundingClientRect();
      if (surfaceBox.width > 200 && surfaceBox.left >= -1 && surfaceBox.right <= window.innerWidth + 1
        && actionBox && identityBox && Math.abs(actionBox.left - identityBox.left) <= 2) break;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    const link = surface.querySelector(':scope > .jin-link-card');
    const action = surface.querySelector(':scope > .jin-link-card__preview-action.jin-map-action');
    const identity = link?.querySelector('.jin-link-card__identity');
    const box = (element) => {
      if (!element) return null;
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    return {
      surface: box(surface), link: box(link), action: box(action), identity: box(identity),
      frameCount: surface.querySelectorAll(':scope > .jin-link-card__map').length,
      surfaceDisplay: getComputedStyle(surface).display,
      surfaceBorder: Number.parseFloat(getComputedStyle(surface).borderTopWidth),
      surfaceBackground: getComputedStyle(surface).backgroundColor,
      linkBorder: link ? Number.parseFloat(getComputedStyle(link).borderTopWidth) : -1,
      linkHeight: link?.getBoundingClientRect().height ?? 0,
      href: link?.getAttribute('href'),
      viewportWidth: window.innerWidth,
    };
  });
  const assertUnloadedSurface = (metrics, label) => {
    const { surface, link, action, identity } = metrics;
    if (!surface || !link || !action || !identity || metrics.frameCount !== 0 || metrics.surfaceDisplay !== 'grid'
      || metrics.surfaceBorder < 0.5 || metrics.surfaceBorder > 1.5 || metrics.linkBorder > 0.1
      || metrics.surfaceBackground === 'rgba(0, 0, 0, 0)' || metrics.linkHeight > 104 || metrics.href !== shortMapUrl
      || link.left < surface.left - 1 || link.right > surface.right + 1
      || action.left < surface.left - 1 || action.right > surface.right + 1
      || action.top < link.bottom - 1 || Math.abs(action.left - identity.left) > 2
      || surface.left < -1 || surface.right > metrics.viewportWidth + 1) {
      throw new Error(`${label} unloaded map is not one aligned Reading surface: ${JSON.stringify(metrics)}`);
    }
  };
  assertUnloadedSurface(await unloadedSurfaceMetrics(readShortSurface), 'Desktop');
  const readShortMap = reading.getByRole('button', { name: 'Carregar mapa', exact: true }).first();
  await readShortMap.focus();
  await readShortMap.press('Enter');
  const readShortReload = readShortSurface.getByRole('button', { name: 'Recarregar mapa', exact: true });
  await readShortReload.waitFor({ state: 'visible' });
  if (!(await reading.getByText('Parque Ibirapuera', { exact: true }).isVisible())) throw new Error('Loading a map replaced its title in Reading mode');
  const loadedSurfaceMetrics = async () => readShortSurface.evaluate(async (surface) => {
    // Loading replaces preview metadata and mounts the frame asynchronously.
    // Wait for the final grouped cascade rather than sampling an intermediate
    // pre-grouped frame that can survive for a few paints in headless Chromium.
    for (let frame = 0; frame < 60; frame += 1) {
      const style = getComputedStyle(surface);
      const border = Number.parseFloat(style.borderTopWidth);
      const padding = Number.parseFloat(style.paddingInlineStart);
      const surfaceBox = surface.getBoundingClientRect();
      const mapBox = surface.querySelector(':scope > .jin-link-card__map')?.getBoundingClientRect();
      if (border >= 0.5 && border <= 1.5 && padding >= 15 && style.backgroundColor !== 'rgba(0, 0, 0, 0)'
        && surfaceBox.width > 200 && surfaceBox.left >= -1 && surfaceBox.right <= window.innerWidth + 1
        && mapBox && mapBox.width > 150) break;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    const link = surface.querySelector(':scope > .jin-link-card');
    const reload = surface.querySelector(':scope > .jin-link-card__preview-action');
    const frame = surface.querySelector(':scope > .jin-link-card__map');
    const identity = link?.querySelector('.jin-link-card__identity');
    const box = (element) => {
      if (!element) return null;
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    const surfaceBox = box(surface); const linkBox = box(link); const reloadBox = box(reload); const frameBox = box(frame);
    return {
      surface: surfaceBox, link: linkBox, reload: reloadBox, frame: frameBox, identity: box(identity),
      frameCount: surface.querySelectorAll(':scope > .jin-link-card__map').length,
      surfaceDisplay: getComputedStyle(surface).display,
      surfaceBorder: Number.parseFloat(getComputedStyle(surface).borderTopWidth),
      surfaceBackground: getComputedStyle(surface).backgroundColor,
      linkBorder: link ? Number.parseFloat(getComputedStyle(link).borderTopWidth) : -1,
      linkBackground: link ? getComputedStyle(link).backgroundColor : '',
      href: link?.getAttribute('href'),
      viewportWidth: window.innerWidth,
    };
  });
  const assertLoadedSurface = (metrics, label) => {
    const { surface, link, reload, frame, identity } = metrics;
    if (!surface || !link || !reload || !frame || !identity || metrics.frameCount !== 1 || metrics.surfaceDisplay !== 'grid'
      || metrics.surfaceBorder < 0.5 || metrics.linkBorder > 0.1 || metrics.href !== shortMapUrl
      || metrics.surfaceBackground === 'rgba(0, 0, 0, 0)'
      || link.left < surface.left - 1 || link.right > surface.right + 1
      || reload.left < surface.left - 1 || reload.right > surface.right + 1
      || frame.left < surface.left - 1 || frame.right > surface.right + 1
      || Math.abs(reload.left - identity.left) > 2 || Math.abs(reload.left - frame.left) > 2
      || reload.top < link.bottom - 1 || frame.top < reload.bottom - 1
      || reload.top - link.bottom < 6 || reload.top - link.bottom > 18
      || frame.top - reload.bottom < 6 || frame.top - reload.bottom > 18
      || frame.width < surface.width * 0.85 || surface.left < -1 || surface.right > metrics.viewportWidth + 1) {
      throw new Error(`${label} loaded map is not one bounded Reading surface: ${JSON.stringify(metrics)}`);
    }
  };
  assertLoadedSurface(await loadedSurfaceMetrics(), 'Desktop');
  const historyCascade = await readShortSurface.evaluate((surface) => {
    const probe = document.createElement('div'); probe.className = 'notes-history__preview';
    const clone = surface.cloneNode(true);
    const frame = clone.querySelector('iframe');
    if (frame) {
      const inertFrame = document.createElement('div');
      inertFrame.className = frame.className;
      frame.replaceWith(inertFrame);
    }
    probe.append(clone); document.body.append(probe);
    const link = clone.querySelector(':scope > .jin-link-card');
    const result = {
      display: getComputedStyle(clone).display,
      surfaceBorder: Number.parseFloat(getComputedStyle(clone).borderTopWidth),
      linkBorder: link ? Number.parseFloat(getComputedStyle(link).borderTopWidth) : -1,
    };
    probe.remove(); return result;
  });
  if (historyCascade.display !== 'grid' || historyCascade.surfaceBorder < 0.5 || historyCascade.linkBorder > 0.1) {
    throw new Error(`History preview missed the unified loaded-map cascade: ${JSON.stringify(historyCascade)}`);
  }
  await readShortSurface.locator('.jin-link-card__map').evaluate(frame => { frame.dataset.smokeOriginalFrame = 'true'; });
  await readShortReload.click();
  if (await readShortSurface.locator('.jin-link-card__map').count() !== 1
    || await readShortSurface.locator('[data-smoke-original-frame]').count() !== 0) {
    throw new Error('Reloading the Reading map retained an obsolete frame');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  assertLoadedSurface(await loadedSurfaceMetrics(), '390px');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: 'Switch to edit mode', exact: true }).click();
  await cards.first().waitFor({ state: 'visible' });
  assertEditMapUnchanged(await editMapMetrics(), 'Read-to-Edit', initialEditMapMetrics);
  await page.getByRole('button', { name: 'Switch to reading mode', exact: true }).click();
  const reenteredSurface = page.getByRole('region', { name: 'Reading view', exact: true })
    .locator('.jin-link-card-wrap').filter({ hasText: 'Parque Ibirapuera' }).first();
  await reenteredSurface.waitFor({ state: 'visible' });
  assertUnloadedSurface(await unloadedSurfaceMetrics(reenteredSurface), 'Read re-entry desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  assertUnloadedSurface(await unloadedSurfaceMetrics(reenteredSurface), 'Read re-entry 390px');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: 'Switch to edit mode', exact: true }).click();

  const directMap = 'Mapa direto.\n\n[Museum](https://www.google.com/maps/place/SAKA+Museum/@-8.7895889,115.1431983,17z "jin-card")';
  await writeDoc(directMap);
  const sourceMap = page.locator('.cm-source-embed-widget');
  await sourceMap.waitFor({ state: 'visible' });
  const sourceControls = sourceMap.locator('.cm-source-embed-widget__controls');
  await sourceControls.locator('> summary').click();
  await sourceControls.getByRole('button', { name: 'Renomear título', exact: true }).click();
  await sourceControls.getByRole('textbox', { name: 'Título', exact: true }).fill('Parque Ibirapuera');
  await sourceControls.getByRole('textbox', { name: 'Título', exact: true }).press('Enter');
  await page.waitForFunction(() => document.querySelector('.notes-detail-pane .note-detail__body')?._cmHandle?.getDoc().includes('[Parque Ibirapuera]'));
  const directCustom = await readDoc();
  if (!directCustom.includes('jin-card | jin-title')) throw new Error(`Direct map rename did not set custom-title intent: ${directCustom}`);
  const directLoad = sourceMap.getByRole('button', { name: 'Carregar mapa: Parque Ibirapuera', exact: true });
  const directBeforeLoad = await readDoc();
  await directLoad.focus();
  await directLoad.press('Enter');
  await sourceMap.getByRole('button', { name: 'Recarregar mapa: Parque Ibirapuera', exact: true }).waitFor({ state: 'visible' });
  if (await readDoc() !== directBeforeLoad || await sourceMap.locator('iframe').count() !== 1) throw new Error('Keyboard-loading a direct map changed source or duplicated its frame');
  if ((await sourceMap.locator('figcaption').textContent())?.trim() !== 'Parque Ibirapuera') throw new Error('Direct map preview lost its custom title');

  await page.getByRole('button', { name: 'Switch to reading mode', exact: true }).click();
  const directReading = page.getByRole('region', { name: 'Reading view', exact: true });
  const readDirectMap = directReading.locator('.jin-source-embed');
  await readDirectMap.waitFor({ state: 'visible' });
  if ((await readDirectMap.locator('figcaption').textContent())?.trim() !== 'Parque Ibirapuera') throw new Error('Read/History renderer lost the direct map title');
  const readDirectLoad = readDirectMap.getByRole('button', { name: 'Carregar mapa: Parque Ibirapuera', exact: true });
  await readDirectLoad.click();
  await readDirectMap.getByRole('button', { name: 'Recarregar mapa: Parque Ibirapuera', exact: true }).waitFor({ state: 'visible' });
  if ((await readDirectMap.locator('figcaption').textContent())?.trim() !== 'Parque Ibirapuera') throw new Error('Read/History renderer removed the title after loading the map');
  if (await readDirectMap.locator('iframe').count() !== 1) throw new Error('Read/History map did not keep exactly one frame');
  await page.getByRole('button', { name: 'Switch to edit mode', exact: true }).click();
  await page.evaluate(() => { document.documentElement.lang = 'en'; });
}

async function verifyNotesHorizontalScrollGuard(page) {
  const reportedMarkdown = '## Dia 1\n\n\n***\n## Dia 2\n\n';
  const longDocument = reportedMarkdown + Array.from({ length: 64 }, (_, index) => `Paragraph ${index + 1} keeps this real Notes reading surface vertically scrollable.`).join('\n\n');
  const widths = [
    { width: 1200, height: 800, label: 'split 1200' },
    { width: 640, height: 800, label: '640 seam' },
    { width: 641, height: 800, label: '641 seam' },
    { width: 1440, height: 800, label: 'wide desktop' },
    { width: 390, height: 844, label: 'compact' },
  ];
  await page.setViewportSize({ width: widths[0].width, height: widths[0].height });
  const editor = await openFixtureNote(page);
  const original = await page.locator('.notes-detail-pane .note-detail__body').evaluate((body) => body._cmHandle?.getDoc());
  if (typeof original !== 'string') throw new Error('Notes editor did not expose its current document');
  await page.evaluate((source) => document.querySelector('.notes-detail-pane .note-detail__body')?._cmHandle?.setDoc(source), longDocument);
  await page.locator('.notes-detail-pane .note-detail__body').evaluate((body) => body._cmHandle?.flush());

  const waitForResponsiveNotesLayout = async (viewport) => {
    const wide = viewport.width >= 1100;
    await page.waitForFunction((expectsSplit) => {
      const notes = document.querySelector('[data-section-name="notes"]');
      const list = notes?.querySelector('[data-notes-target="listPanel"]');
      const region = notes?.querySelector('.cm-scroll-region');
      if (!notes?.classList.contains('detail-open') || !region) return false;
      if (notes.classList.contains('notes-split') !== expectsSplit) return false;
      if (!expectsSplit && (!list?.classList.contains('hidden') || region.clientWidth < window.innerWidth * 0.5)) return false;
      return region.clientWidth > 0;
    }, wide);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };

  const assess = async (viewport, mode, dividerSelector, focusTitle) => {
    if (focusTitle) await page.locator('.notes-detail-pane .browse-detail__title').focus();
    await page.locator(dividerSelector).waitFor({ state: 'visible' });
    const metrics = await page.evaluate(({ dividerSelector, focusTitle }) => {
      const region = document.querySelector('.notes-detail-pane .cm-scroll-region');
      const divider = document.querySelector(dividerSelector);
      const title = document.querySelector('.notes-detail-pane .browse-detail__title');
      const editor = document.querySelector('.notes-detail-pane .cm-content[contenteditable="true"]');
      if (!region || !divider || !title) throw new Error('Notes divider geometry is unavailable');
      region.scrollTop = Math.min(16, Math.max(0, region.scrollHeight - region.clientHeight));
      const regionRect = region.getBoundingClientRect();
      const dividerRect = divider.getBoundingClientRect();
      return {
        clientWidth: region.clientWidth,
        scrollWidth: region.scrollWidth,
        scrollHeight: region.scrollHeight,
        clientHeight: region.clientHeight,
        scrollTop: region.scrollTop,
        overflowX: getComputedStyle(region).overflowX,
        dividerVisible: dividerRect.left >= regionRect.left - 1 && dividerRect.right <= regionRect.right + 1 && dividerRect.bottom >= regionRect.top && dividerRect.top <= regionRect.bottom,
        focusCorrect: focusTitle ? document.activeElement === title : document.activeElement !== editor,
      };
    }, { dividerSelector, focusTitle });
    if (metrics.scrollHeight <= metrics.clientHeight || metrics.scrollTop <= 0) throw new Error(`${viewport.label} did not exercise ${mode}-mode vertical scrolling: ${JSON.stringify(metrics)}`);
    if (metrics.scrollWidth > metrics.clientWidth + 1 || ['auto', 'scroll'].includes(metrics.overflowX)) throw new Error(`${viewport.label} exposed a ${mode}-mode horizontal Notes scrollbar above the footer: ${JSON.stringify(metrics)}`);
    if (!metrics.dividerVisible || !metrics.focusCorrect) throw new Error(`${viewport.label} clipped the ${mode}-mode divider or lost the expected focus: ${JSON.stringify(metrics)}`);
  };

  for (const viewport of widths) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await waitForResponsiveNotesLayout(viewport);
    await assess(viewport, 'Edit', '.notes-detail-pane .cm-horizontal-rule', true);
    await page.getByRole('button', { name: 'Switch to reading mode', exact: true }).click();
    await page.getByRole('region', { name: 'Reading view', exact: true }).waitFor({ state: 'visible' });
    await assess(viewport, 'Read', '.notes-detail-pane .cm-reading-wrapper hr', false);
    await page.getByRole('button', { name: 'Switch to edit mode', exact: true }).click();
    await editor.waitFor({ state: 'visible' });
  }

  await page.evaluate((source) => document.querySelector('.notes-detail-pane .note-detail__body')?._cmHandle?.setDoc(source), original);
  await page.locator('.notes-detail-pane .note-detail__body').evaluate((body) => body._cmHandle?.flush());
}

async function verifyNoteRowContextMenu(page) {
  await page.setViewportSize({ width: 1280, height: 800 });
  const editor = await openFixtureNote(page);
  const activeEditor = await editor.elementHandle();
  const target = page.locator('.browse-row__inner[data-note-id="n2"]');
  await target.waitFor({ state: 'visible' });

  await target.click({ button: 'right' });
  const menu = page.locator('[data-note-context-menu]');
  await menu.waitFor({ state: 'visible' });
  if (await target.getAttribute('data-context-target') !== 'true') throw new Error('Right-click did not mark its note row as the context-menu target');
  await menu.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  const rename = page.getByRole('dialog', { name: 'Rename note', exact: true });
  await rename.waitFor({ state: 'visible' });
  await rename.getByRole('button', { name: 'Cancel', exact: true }).click();
  await rename.waitFor({ state: 'hidden' });
  if (!(await editor.evaluate((element, original) => element === original, activeEditor))) throw new Error('A context action on another note replaced the active editor');

  const assertFlyoutChoice = async (triggerName, flyoutName, choice) => {
    await target.click({ button: 'right' });
    await menu.waitFor({ state: 'visible' });
    const trigger = menu.getByRole('menuitem', { name: triggerName, exact: true });
    await trigger.click();
    const flyout = page.getByRole('menu', { name: flyoutName, exact: true });
    await flyout.waitFor({ state: 'visible' });
    await choice(flyout).waitFor({ state: 'visible' });
    const geometry = await choice(flyout).evaluate((button) => {
      const flyout = button.closest('[role="menu"]');
      const root = document.querySelector('[data-note-context-menu]');
      if (!flyout || !root) throw new Error('Context-menu geometry is unavailable');
      const buttonRect = button.getBoundingClientRect();
      const flyoutRect = flyout.getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();
      const hitX = buttonRect.left + buttonRect.width / 2;
      const hitY = buttonRect.top + buttonRect.height / 2;
      const hit = document.elementFromPoint(hitX, hitY);
      const clippingAncestors = [];
      for (let parent = flyout.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if ([style.overflow, style.overflowX, style.overflowY].some((value) => value !== 'visible')) {
          clippingAncestors.push({ tag: parent.tagName, className: parent.className, overflow: style.overflow, overflowX: style.overflowX, overflowY: style.overflowY });
        }
      }
      return {
        hit: hit === button || button.contains(hit),
        extendsPastRoot: flyoutRect.right > rootRect.right + 2 || flyoutRect.left < rootRect.left - 2,
        hitPointPastRoot: hitX > rootRect.right + 2 || hitX < rootRect.left - 2,
        clippingAncestors,
      };
    });
    if (!geometry.extendsPastRoot || !geometry.hitPointPastRoot || !geometry.hit || geometry.clippingAncestors.length) {
      throw new Error(`${flyoutName} flyout was clipped or could not receive pointer input: ${JSON.stringify(geometry)}`);
    }
    await page.keyboard.press('Escape');
    await flyout.waitFor({ state: 'hidden' });
    if (!(await trigger.evaluate((element) => element === document.activeElement))) throw new Error(`${flyoutName} Escape did not return focus to its trigger`);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    if (!(await target.evaluate((element) => element === document.activeElement))) throw new Error(`${flyoutName} cleanup did not return focus to its row`);
  };

  await assertFlyoutChoice('Tags', 'Tags', flyout => flyout.getByRole('menuitemcheckbox').first());
  await assertFlyoutChoice('Move to', 'Move note', flyout => flyout.getByRole('menuitem', { name: 'Studio', exact: true }));

  await target.focus();
  await page.keyboard.press('Shift+F10');
  await menu.waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const menu = document.querySelector('[data-note-context-menu]');
    return Boolean(menu?.contains(document.activeElement));
  });
  await page.keyboard.press('ArrowDown');
  const movedFocus = await page.evaluate(() => document.activeElement?.getAttribute('data-note-context-action'));
  if (!movedFocus) throw new Error('ArrowDown did not keep focus on a context-menu action');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  if (!(await target.evaluate((element) => element === document.activeElement))) throw new Error('Context-menu Escape did not return focus to its row');
}

/** Simulate the native overlay contract while retaining real production layout. */
async function verifyHiddenNativeNavigation(page) {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.evaluate(() => { document.documentElement.dataset.nativeMacosOverlay = 'true'; });
  const editor = await openFixtureNote(page);
  const before = await editor.evaluate((element) => { window.__hiddenSidebarEditor = element; return element.textContent; });
  const hide = page.getByRole('button', { name: 'Collapse navigation', exact: true });
  await hide.click();
  await page.waitForFunction(() => document.querySelector('.jin-shell')?.dataset.navVisible === 'false');
  const metrics = await page.evaluate(() => {
    const box = (selector) => {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`Missing hidden-navigation element ${selector}`);
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
    };
    return {
      library: box('.notes-list-pane'),
      search: box('.notes-list-pane .notes-search'),
      list: box('.notes-explorer__view-button[data-notes-target="listViewButton"]'),
      cards: box('.notes-explorer__view-button[data-notes-target="cardsViewButton"]'),
      detail: box('.notes-detail-pane'),
      back: box('.notes-detail-pane__header .browse-back-btn'),
      titlebar: box('.jin-content-navigation'),
      nativeDrag: box('.jin-native-content-drag'),
      rail: box('.jin-sidebar'),
      expand: box('.jin-sidebar-toggle'),
    };
  });
  if (metrics.search.width < metrics.library.width * 0.75
      || Math.abs(metrics.list.y - metrics.cards.y) > 1
      || metrics.back.x - metrics.detail.x > 24
      || metrics.titlebar.height > 1
      || metrics.nativeDrag.width < 100 || metrics.nativeDrag.height < 6
      || metrics.expand.y < 52
      || metrics.rail.width < 86 || metrics.rail.width > 96) {
    throw new Error(`Hidden native Notes layout squeezed controls or overlapped window chrome: ${JSON.stringify(metrics)}`);
  }
  if (!(await editor.evaluate((element) => element === window.__hiddenSidebarEditor)) || await editor.textContent() !== before) {
    throw new Error('Toggling shared navigation replaced the active Notes editor or its content');
  }

  for (const [name, expected] of [
    ['Today — agenda view', 'today'], ['Tasks', 'tasks'], ['Notes', 'notes'], ['Calendar', 'events'], [/^Notifications/, 'notifications'], ['Settings', 'settings'],
  ]) {
    await page.getByRole('navigation', { name: 'Application navigation', exact: true }).getByRole('link', { name, exact: typeof name === 'string' }).click();
    const geometry = await page.evaluate(() => {
      const section = [...document.querySelectorAll('[data-section-name]')].find((element) => !element.classList.contains('hidden'));
      const drag = document.querySelector('.jin-native-content-drag');
      const sectionRect = section?.getBoundingClientRect();
      const dragRect = drag?.getBoundingClientRect();
      const current = document.querySelector('[data-router-target="navItem"][aria-current="page"]');
      return {
        section: section?.getAttribute('data-section-name'),
        current: current?.getAttribute('data-section'),
        dragWidth: dragRect?.width ?? 0,
        dragHeight: dragRect?.height ?? 0,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    });
    if (geometry.current !== expected
      || geometry.dragWidth < 100 || geometry.dragHeight < 6 || geometry.overflow) {
      throw new Error(`Hidden native route did not retain titlebar clearance: ${JSON.stringify(geometry)}`);
    }
    if (geometry.section === 'tasks') {
      const alignment = await page.evaluate(() => {
        const panel = document.querySelector('[data-tasks-target="listPanel"]');
        const header = panel.querySelector('.jin-workspace-header--paired').getBoundingClientRect();
        const list = panel.querySelector('[data-tasks-target="list"]').getBoundingClientRect();
        return { headerLeft: header.left, listLeft: list.left, headerRight: header.right, listRight: list.right };
      });
      if (Math.abs(alignment.headerLeft - alignment.listLeft) > 1 || Math.abs(alignment.headerRight - alignment.listRight) > 1) {
        throw new Error(`Hidden Tasks heading and list use different working widths: ${JSON.stringify(alignment)}`);
      }
    }
    await assertNoHorizontalOverflow(page, `hidden native ${geometry.section}`);
  }

  const compactLink = (name) => page.getByRole('navigation', { name: 'Application navigation', exact: true })
    .getByRole('link', { name, exact: true });
  const compactTrigger = (name) => page.getByRole('button', { name, exact: true });
  let compactTitleBaseline;
  const assertCompactTitle = async (selector, triggerName) => {
    const title = page.locator(selector).filter({ visible: true });
    await title.waitFor({ state: 'visible' });
    const geometry = await title.evaluate((element, name) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const text = range.getBoundingClientRect();
      const trigger = [...document.querySelectorAll('.jin-page-context-trigger')]
        .find(node => node.getAttribute('aria-label') === name && node.getBoundingClientRect().width > 0);
      if (!trigger) throw new Error('Missing visible context trigger');
      const menu = trigger.getBoundingClientRect();
      return { x: text.left, y: text.top,
        gap: menu.left - text.right, centerOffset: Math.abs((menu.top + menu.bottom - text.top - text.bottom) / 2),
        fontSize: parseFloat(getComputedStyle(element).fontSize) };
    }, triggerName);
    if (geometry.gap < 0 || geometry.gap > 16 || geometry.centerOffset > 8) {
      throw new Error(`Context menu must trail the visible title: ${selector} ${JSON.stringify(geometry)}`);
    }
    compactTitleBaseline ??= geometry;
    for (const key of ['x', 'y', 'fontSize']) {
      if (Math.abs(geometry[key] - compactTitleBaseline[key]) > 2) {
        throw new Error(`Workspace title alignment differs for ${selector}: ${JSON.stringify(geometry)}`);
      }
    }
  };

  for (const [name, expected] of [['Today — agenda view', 'today'], [/^Notifications/, 'notifications']]) {
    await compactLink(name).click();
    await page.waitForFunction((section) => document.querySelector('.jin-shell')?.dataset.activeSection === section, expected);
    if (await page.locator('.jin-page-context-trigger:visible').count()) {
      throw new Error(`${expected} exposed a contextual action without a contextual menu`);
    }
  }

  await compactLink('Tasks').click();
  await page.waitForFunction(() => document.querySelector('.jin-shell')?.dataset.activeSection === 'tasks');
  const taskLists = compactTrigger('Task lists');
  await taskLists.waitFor({ state: 'visible' });
  await assertCompactTitle('.tasks-workspace-title', 'Task lists');
  await taskLists.click();
  await page.locator('[data-sidebar-context="tasks"]').waitFor({ state: 'visible' });
  await taskLists.click();
  await page.locator('[data-sidebar-context="tasks"]').waitFor({ state: 'hidden' });

  await compactLink('Notes').click();
  await page.waitForFunction(() => document.querySelector('.jin-shell')?.dataset.activeSection === 'notes');
  const folders = compactTrigger('Folders');
  await folders.waitFor({ state: 'visible' });
  await assertCompactTitle('.notes-workspace-title', 'Folders');
  await folders.click();
  await page.locator('[data-sidebar-context="notes"]').waitFor({ state: 'visible' });
  await folders.click();
  await page.locator('[data-sidebar-context="notes"]').waitFor({ state: 'hidden' });

  await compactLink('Calendar').click();
  await page.waitForFunction(() => document.querySelector('.jin-shell')?.dataset.activeSection === 'events');
  const calendars = compactTrigger('Calendars');
  await calendars.waitFor({ state: 'visible' });
  await assertCompactTitle('.calendar-month-view .calendar-month-label', 'Calendars');
  await calendars.click();
  await page.locator('[data-sidebar-context="events"]').waitFor({ state: 'visible' });
  await calendars.click();
  await page.locator('[data-sidebar-context="events"]').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Day', exact: true }).click();
  await calendars.waitFor({ state: 'visible' });
  await assertCompactTitle('.calendar-day-view .calendar-month-label', 'Calendars');
  await page.evaluate(() => {
    localStorage.setItem('jin:event-locale', 'pt-BR');
    window.dispatchEvent(new Event('jin:event-locale-changed'));
  });
  const portugueseDayTitle = page.locator('.calendar-day-view .calendar-month-label');
  await portugueseDayTitle.waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('.calendar-day-view .calendar-month-label')?.textContent?.includes('de') === true);
  const portugueseDayLayout = await page.evaluate(() => {
    const rect = (selector) => {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`Missing Calendar Day header element ${selector}`);
      const { left, right, top, bottom, height } = element.getBoundingClientRect();
      return { left, right, top, bottom, height };
    };
    const heading = rect('.calendar-day-view .calendar-month-label');
    const leading = rect('.calendar-day-view .calendar-month-leading');
    const controls = rect('.calendar-day-view .calendar-month-controls');
    const title = document.querySelector('.calendar-day-view .calendar-month-label');
    const titleRange = document.createRange();
    titleRange.selectNodeContents(title);
    const lineTops = [...titleRange.getClientRects()]
      .filter(({ width, height }) => width > 0 && height > 0)
      .map(({ top }) => Math.round(top))
      .filter((top, index, tops) => tops.indexOf(top) === index);
    return {
      heading, leading, controls, lineTops,
      redundantIdentity: !!document.querySelector('.calendar-day-view .calendar-workspace-title'),
      backInLeading: !!document.querySelector('.calendar-day-view .calendar-month-leading .calendar-back-btn'),
      backInViewControls: !!document.querySelector('.calendar-day-view .calendar-view-controls .calendar-back-btn'),
      viewPicker: !!document.querySelector('.calendar-day-view .calendar-view-controls .calendar-view-switch'),
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  if (portugueseDayLayout.redundantIdentity || portugueseDayLayout.backInLeading
    || portugueseDayLayout.backInViewControls || !portugueseDayLayout.viewPicker
    || portugueseDayLayout.heading.right > portugueseDayLayout.controls.right + 1
    || portugueseDayLayout.heading.left < portugueseDayLayout.leading.left - 1
    || portugueseDayLayout.lineTops.length !== 1
    || portugueseDayLayout.overflow) {
    throw new Error(`Localized Calendar Day header lost its coherent structure: ${JSON.stringify(portugueseDayLayout)}`);
  }
  await page.evaluate(() => {
    localStorage.setItem('jin:event-locale', 'en');
    window.dispatchEvent(new Event('jin:event-locale-changed'));
  });
  await calendars.click();
  await page.locator('[data-sidebar-context="events"]').waitFor({ state: 'visible' });
  await calendars.click();
  await page.locator('[data-sidebar-context="events"]').waitFor({ state: 'hidden' });

  await compactLink('Settings').click();
  await page.waitForFunction(() => document.querySelector('.jin-shell')?.dataset.activeSection === 'settings');
  const settingsCategories = compactTrigger('Settings categories');
  await settingsCategories.waitFor({ state: 'visible' });
  await assertCompactTitle('.settings-pane__title', 'Settings categories');
  await settingsCategories.click();
  await page.locator('[data-sidebar-context="settings"]').waitFor({ state: 'visible' });
  await settingsCategories.click();
  await page.locator('[data-sidebar-context="settings"]').waitFor({ state: 'hidden' });


  // At the real 1100px split seam, an open Note covers and inerts its list.
  // The route control must move to the live detail header instead of leaving
  // a visible-looking control stranded under the covered pane.
  await page.setViewportSize({ width: 960, height: 800 });
  await compactLink('Notes').click();
  await page.waitForFunction(() => document.querySelector('.jin-shell')?.dataset.activeSection === 'notes');
  const narrowBack = page.locator('.notes-detail-pane .browse-back-btn');
  if (await narrowBack.isVisible()) await narrowBack.click();
  const narrowRow = page.locator('.browse-row__inner[data-note-id="n1"]');
  await narrowRow.waitFor({ state: 'visible' });
  await narrowRow.click();
  await page.locator('.notes-detail-pane .cm-content[contenteditable="true"]').waitFor({ state: 'visible' });
  await folders.waitFor({ state: 'visible' });
  await folders.click();
  await page.locator('[data-sidebar-context="notes"]').waitFor({ state: 'visible' });
  await folders.click();
  await page.locator('[data-sidebar-context="notes"]').waitFor({ state: 'hidden' });

  const stableEditor = page.locator('.notes-detail-pane .cm-content[contenteditable="true"]');
  const stableEditorText = await stableEditor.textContent();
  await page.evaluate((element) => { window.__hiddenSidebarEditor = element; }, await stableEditor.elementHandle());
  await page.setViewportSize({ width: 1200, height: 800 });
  const expand = page.getByRole('button', { name: 'Expand navigation', exact: true });
  await expand.focus();
  await page.keyboard.press('Enter');
  await hide.waitFor({ state: 'visible' });
  await hide.click();
  if (!(await stableEditor.evaluate((element) => element === window.__hiddenSidebarEditor)) || await stableEditor.textContent() !== stableEditorText) {
    throw new Error('Expanding and re-collapsing navigation replaced the active Notes editor or its content');
  }
  await page.evaluate(() => { delete document.documentElement.dataset.nativeMacosOverlay; delete window.__hiddenSidebarEditor; });
}

async function verifyCompactDisclosure(page, accessibility) {
  await page.setViewportSize({ width: accessibility ? 320 : 390, height: 844 });
  if (accessibility) {
    await navigateTo(page, 'Settings');
    const slider = page.getByRole('slider', { name: 'Text size', exact: true });
    await slider.focus(); await page.keyboard.press('End');
    if ((await slider.getAttribute('aria-valuetext'))?.includes('310%') !== true) throw new Error('Settings did not set accessibility text scale');
  }
  await openFixtureNote(page);
  // Native <summary> preserves its disclosure keyboard behavior, but its
  // platform accessibility role is not consistently exposed as Button.
  // Scope the real named trigger under the toolbar without inventing a role.
  const more = page.getByRole('toolbar', { name: 'Formatting toolbar', exact: true }).locator('.cm-toolbar__more-trigger[aria-label="More formatting options"]');
  await more.click();
  const panel = page.locator('.cm-toolbar__more-panel');
  await panel.waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const panel = document.querySelector('.cm-toolbar__more-panel');
    if (!panel) return false;
    const rect = panel.getBoundingClientRect();
    const inset = 1;
    return rect.left >= -inset && rect.right <= window.innerWidth + inset
      && rect.top >= -inset && rect.bottom <= window.innerHeight + inset;
  });
  await assertNoHorizontalOverflow(page, accessibility ? 'AX compact More' : 'compact More');
  for (const name of ['Heading 1', 'Insert table', 'Inline code', 'Numbered list', 'Blockquote', 'Add image or attachment']) await panel.getByRole('button', { name, exact: true }).waitFor({ state: 'visible' });
  const lastCommand = panel.getByRole('button', { name: 'Add image or attachment', exact: true });
  await lastCommand.scrollIntoViewIfNeeded();
  const lastBox = await lastCommand.boundingBox();
  if (!lastBox || lastBox.y < -1 || lastBox.y + lastBox.height > (accessibility ? 844 : 844) + 1) throw new Error(`${accessibility ? 'AX ' : ''}More did not keep Typewriter reachable`);
  await more.focus(); await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  if (!(await more.evaluate((element) => element === document.activeElement))) throw new Error('Escape did not restore focus to More trigger');

  const assertPopupBounds = async (popup, label) => {
    await page.waitForFunction((selector) => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      return Boolean(rect && rect.left >= -1 && rect.right <= window.innerWidth + 1 && rect.top >= -1 && rect.bottom <= window.innerHeight + 1);
    }, popup);
    await assertNoHorizontalOverflow(page, label);
  };
  const writing = page.locator('.cm-footer__menu--writing');
  const writingTrigger = writing.locator('summary');
  const footerActionGeometry = await page.locator('.cm-footer').evaluate((footer) => {
    const footerRect = footer.getBoundingClientRect();
    const actions = [...footer.querySelectorAll('.cm-footer__menu > summary')].map((summary) => {
      const { left, right, top, bottom } = summary.getBoundingClientRect();
      return { name: summary.getAttribute('aria-label'), left, right, top, bottom };
    });
    const outside = actions.some(({ left, right, top, bottom }) =>
      left < footerRect.left - 1 || right > footerRect.right + 1 || top < footerRect.top - 1 || bottom > footerRect.bottom + 1);
    return { footer: footerRect.toJSON(), actions, outside };
  });
  if (footerActionGeometry.outside) throw new Error(`${accessibility ? 'AX ' : ''}footer actions escaped the writing column: ${JSON.stringify(footerActionGeometry)}`);
  await writingTrigger.click();
  await assertPopupBounds('.cm-footer__menu--writing .cm-footer__menu-panel', `${accessibility ? 'AX ' : ''}compact Writing`);
  const writingPanelBox = await writing.locator('.cm-footer__menu-panel').boundingBox();
  if (!writingPanelBox || writingPanelBox.width < 220) throw new Error(`${accessibility ? 'AX ' : ''}Writing panel is too narrow to use: ${JSON.stringify(writingPanelBox)}`);
  for (const name of ['Serif', 'Sans serif', 'Comfortable', 'Wide', 'Focus mode', 'Typewriter scrolling']) await writing.getByRole('button', { name, exact: true }).waitFor({ state: 'visible' });
  const writingChoiceGeometry = await writing.evaluate((menu) => {
    const choices = [...menu.querySelectorAll('.cm-footer__menu-panel > button')].map((button) => {
      const { left, right, top, bottom } = button.getBoundingClientRect();
      return { name: button.textContent?.trim(), left, right, top, bottom };
    });
    const overlaps = choices.some((choice, index) => choices.slice(index + 1).some((other) =>
      choice.left < other.right && choice.right > other.left && choice.top < other.bottom && choice.bottom > other.top));
    const outside = choices.some(({ left, right, top, bottom }) => left < -1 || right > window.innerWidth + 1 || top < -1 || bottom > window.innerHeight + 1);
    return { overlaps, outside, choices };
  });
  if (writingChoiceGeometry.overlaps || writingChoiceGeometry.outside) throw new Error(`${accessibility ? 'AX ' : ''}Writing choices overlapped or escaped their viewport: ${JSON.stringify(writingChoiceGeometry)}`);
  await writing.getByRole('button', { name: 'Typewriter scrolling', exact: true }).scrollIntoViewIfNeeded();
  await writingTrigger.focus(); await page.keyboard.press('Escape');
  if (!(await writingTrigger.evaluate((element) => element === document.activeElement))) throw new Error('Writing Escape did not restore focus');

  const outline = page.locator('.cm-footer__menu--outline');
  const outlineTrigger = outline.locator('summary');
  await outlineTrigger.click();
  await assertPopupBounds('.cm-footer__menu--outline .cm-outline', `${accessibility ? 'AX ' : ''}compact Outline`);
  const outlinePanelBox = await outline.locator('.cm-outline').boundingBox();
  if (!outlinePanelBox || outlinePanelBox.width < 220) throw new Error(`${accessibility ? 'AX ' : ''}Outline panel is too narrow to use: ${JSON.stringify(outlinePanelBox)}`);
  await outlineTrigger.focus(); await page.keyboard.press('Escape');
  if (!(await outlineTrigger.evaluate((element) => element === document.activeElement))) throw new Error('Outline Escape did not restore focus');
}

const browser = await chromium.launch({ executablePath: await findInstalledHeadlessShell() });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce' });
await context.addInitScript(() => { localStorage.setItem('jin.appearance', 'light'); });
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
page.on('pageerror', (error) => consoleErrors.push(error.message));
await page.route(`${ORIGIN}/**`, fulfillDist);

try {
  await page.clock.setFixedTime(new Date('2026-08-20T10:00:00Z'));
  await page.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' });
  await verifyEditorWorkflow(page);
  await verifyLinkPreviewCards(page);
  await verifyCustomMapTitles(page);
  await verifyNotesHorizontalScrollGuard(page);
  await verifyNoteRowContextMenu(page);
  await verifyHiddenNativeNavigation(page);
  await verifyCompactDisclosure(page, false);
  await verifyCompactDisclosure(page, true);
  if (consoleErrors.length) throw new Error(`Notes workflow emitted console errors: ${consoleErrors.join('\n')}`);
  await mkdir(dirname(SUCCESS_ARTIFACT), { recursive: true });
  await writeFile(SUCCESS_ARTIFACT, `${JSON.stringify({
    status: 'pass',
    viewport: ['1280x800', '1200x800@native-overlay', '390x844', '320x844@310%'],
    checks: ['selection-toolbar-undo-autosave', 'read-edit', 'link-cancel-focus', 'history-preview-close-focus', 'tags-escape-focus', 'link-card-pointer-actions-and-preview', 'map-title-cancel-focus', 'map-title-occurrence-isolation', 'map-title-undo-redo', 'map-title-hydration-remount-read', 'map-action-glyph-keyboard-reload', 'reading-unloaded-map-single-surface', 'reading-loaded-map-single-surface', 'reading-map-leading-edge-alignment', 'reading-map-reentry-collapse', 'edit-map-render-stability', 'history-loaded-map-single-surface', 'short-and-direct-map-parity', 'notes-horizontal-scroll-guard', 'note-row-context-actions', 'note-row-context-keyboard-focus', 'hidden-native-split-geometry', 'hidden-native-all-routes', 'compact-more-geometry', 'accessibility-more-reachability'],
  }, null, 2)}\n`);
  console.log('Notes writing surface smoke: custom map titles, map actions, undo, read/edit, note row actions, hidden native navigation, compact More, and AX reachability: ok');
} catch (error) {
  await captureFailure(page, error, consoleErrors);
  throw error;
} finally {
  await context.close();
  await browser.close();
}
