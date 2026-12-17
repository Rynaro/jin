// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { JSDOM } from 'jsdom';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { checkDatabaseHealth, databaseHealth, migrateToPortableWorkspace, previewPortableMigration, rebuildDatabaseIndex, repairNotificationCenter, switchVerifiedPortableWorkspace } from '../invoke';
import { databaseHealthReportText, reportOverview } from '../lib/settings/database_health';
import type { DatabaseHealthReportDto } from '../types/dto';
import SettingsController from '../controllers/settings_controller';

const report = (overrides: Partial<DatabaseHealthReportDto> = {}): DatabaseHealthReportDto => ({
  scannedAt: '2026-07-01T10:00:00Z',
  storageMode: 'portable',
  stores: [
    {
      id: 'index', label: 'Search index', layer: 'derived', runtimeScope: 'local', presence: 'present',
      bytes: { main: 2048, wal: 0, shm: 0, total: 2048 },
      check: { state: 'ok', checkedAt: '2026-07-01T10:05:00Z', integrityIssueCount: 0, foreignKeyIssueCount: 0, message: 'path /private/vault should never copy' },
      statistics: [{ id: 'notes', value: 14 }], repair: { kind: 'none', canPrepareRepair: false, reason: null, duplicateDiagnostics: 0, confirmationId: null },
    },
    {
      id: 'notificationCenter', label: 'Notification center', layer: 'operational', runtimeScope: 'local', presence: 'present',
      bytes: { main: 1024, wal: 0, shm: 0, total: 1024 },
      check: { state: 'ok', checkedAt: '2026-07-01T10:05:00Z', integrityIssueCount: 0, foreignKeyIssueCount: 0, message: null },
      statistics: [{ id: 'activeNotifications', value: 2 }], repair: { kind: 'none', canPrepareRepair: false, reason: null, duplicateDiagnostics: 0, confirmationId: null },
    },
    {
      id: 'reminderState', label: 'Reminder state', layer: 'operational', runtimeScope: 'local', presence: 'present',
      bytes: { main: 0, wal: 0, shm: 0, total: 0 },
      check: { state: 'ok', checkedAt: '2026-07-01T10:05:00Z', integrityIssueCount: 0, foreignKeyIssueCount: 0, message: null },
      statistics: [], repair: { kind: 'none', canPrepareRepair: false, reason: null, duplicateDiagnostics: 0, confirmationId: null },
    },
    {
      id: 'syncState', label: 'Calendar sync state', layer: 'operational', runtimeScope: 'workspace', presence: 'missing',
      bytes: { main: 0, wal: 0, shm: 0, total: 0 },
      check: { state: 'notChecked', checkedAt: null, integrityIssueCount: null, foreignKeyIssueCount: null, message: null },
      statistics: [], repair: { kind: 'none', canPrepareRepair: false, reason: null, duplicateDiagnostics: 0, confirmationId: null },
    },
  ],
  ...overrides,
});

describe('database health Settings boundary', () => {
  it('keeps inventory read-only and reserves full checks for the explicit command', async () => {
    const mock = vi.mocked(invoke);
    mock.mockResolvedValue(report());
    await databaseHealth();
    await checkDatabaseHealth();
    await repairNotificationCenter('opaque-confirmation');
    await rebuildDatabaseIndex();
    await previewPortableMigration('/selected/empty-folder');
    await migrateToPortableWorkspace('/selected/empty-folder', 'migration-confirmation');
    await switchVerifiedPortableWorkspace('/selected/empty-folder');
    expect(mock).toHaveBeenNthCalledWith(1, 'database_health', {});
    expect(mock).toHaveBeenNthCalledWith(2, 'check_database_health', {});
    expect(mock).toHaveBeenNthCalledWith(3, 'repair_notification_center', { confirmationId: 'opaque-confirmation' });
    expect(mock).toHaveBeenNthCalledWith(4, 'rebuild_database_index', {});
    expect(mock).toHaveBeenNthCalledWith(5, 'preview_portable_migration', { destination: '/selected/empty-folder' });
    expect(mock).toHaveBeenNthCalledWith(6, 'migrate_to_portable_workspace', { destination: '/selected/empty-folder', confirmationId: 'migration-confirmation' });
    expect(mock).toHaveBeenNthCalledWith(7, 'switch_verified_portable_workspace', { path: '/selected/empty-folder' });
  });

  it('reports created stores separately from a store that has not been created', () => {
    expect(reportOverview(report())).toEqual({ status: 'ok', text: '3 checked · healthy · 1 not created' });
  });

  it('labels quick facts as inventory and excludes raw backend messages, paths, and handles', () => {
    const quick = report({ stores: report().stores.map(store => ({
      ...store,
      check: { ...store.check, state: store.presence === 'present' ? 'notChecked' : store.check.state, checkedAt: null },
      repair: { ...store.repair, confirmationId: 'secret-confirmation-handle' },
    })) });
    const text = databaseHealthReportText(quick, false);
    expect(text).toContain('Inventory time:');
    expect(text).not.toContain('Checked:');
    expect(text).not.toContain('/private/vault');
    expect(text).not.toContain('secret-confirmation-handle');
  });
});

function healthController(): SettingsController {
  const controller = Object.create(SettingsController.prototype) as SettingsController;
  const pane = document.createElement('section');
  pane.dataset.settingsPaneKey = 'database-health';
  pane.hidden = false;
  const status = document.createElement('output');
  const checked = document.createElement('time');
  const scope = document.createElement('p');
  const message = document.createElement('p');
  const stores = document.createElement('div');
  const check = document.createElement('button');
  const copy = document.createElement('button');
  const result = document.createElement('p');
  const error = document.createElement('p'); error.classList.add('hidden');
  const guidance = document.createElement('section'); guidance.hidden = true;
  pane.append(status, checked, scope, message, stores, check, copy, result, error, guidance);
  document.body.append(pane);
  Object.assign(controller, {
    hasDatabaseHealthStatusTarget: true, databaseHealthStatusTarget: status, databaseHealthCheckedAtTarget: checked,
    databaseHealthScopeTarget: scope, databaseHealthMessageTarget: message, databaseHealthStoresTarget: stores,
    databaseHealthCheckBtnTarget: check, databaseHealthCopyBtnTarget: copy, databaseHealthResultTarget: result,
    databaseHealthErrorTarget: error, databaseHealthGuidanceTarget: guidance,
    databaseHealthOperationGeneration: 0, databaseHealthSnapshot: null, databaseHealthHasFullCheck: false,
  });
  return controller;
}

function migrationController(): SettingsController {
  const controller = healthController();
  const migration = document.createElement('section');
  const summary = document.createElement('p');
  const excluded = document.createElement('div'); excluded.hidden = true;
  const excludedLabel = document.createElement('p'); excludedLabel.textContent = 'Excluded from the copy';
  const exclusions = document.createElement('ul'); excluded.append(exclusions);
  excluded.prepend(excludedLabel);
  const status = document.createElement('p');
  const error = document.createElement('p'); error.classList.add('hidden');
  const preview = document.createElement('button');
  const choose = document.createElement('button');
  const copy = document.createElement('button');
  const switchButton = document.createElement('button');
  migration.append(summary, excluded, status, error, preview, choose, copy, switchButton);
  document.body.append(migration);
  Object.assign(controller, {
    hasPortableMigrationTarget: true, portableMigrationTarget: migration, portableMigrationSummaryTarget: summary,
    portableMigrationExclusionsGroupTarget: excluded, portableMigrationExclusionsTarget: exclusions,
    portableMigrationStatusTarget: status, portableMigrationErrorTarget: error, portableMigrationPreviewBtnTarget: preview,
    portableMigrationChooseBtnTarget: choose, portableMigrationRunBtnTarget: copy, portableMigrationSwitchBtnTarget: switchButton,
  });
  return controller;
}

const migrationPreview = () => ({
  sourceMode: 'legacy' as const, canPrepareMigration: true, reason: null,
  canonical: { notes: 14, tasks: 8, events: 3, lists: 2, tags: 4, collections: 1, attachments: 2, files: 34 },
  excludedOperational: ['search index', 'Notification Center', 'credentials'], sourcePreserved: true,
  credentialsNeedReconnect: true, externalSyncPauseRequired: true, confirmationId: 'migration-confirmation', destinationLabel: 'Selected folder',
});

describe('database health controller rendering', () => {
  it('keeps store identity, health, operational counts, and technical details distinct', async () => {
    const controller = healthController();
    const inventory = report({ stores: report().stores.map(store => store.id === 'notificationCenter' ? {
      ...store,
      statistics: [
        { id: 'activeNotifications', value: 2 },
        { id: 'pendingNotificationActions', value: 1 },
        { id: 'events', value: 4145 },
      ],
    } : store) });
    vi.mocked(invoke).mockResolvedValueOnce(inventory);
    await controller.checkDatabaseHealth();

    const notificationCenter = Array.from(controller.databaseHealthStoresTarget.querySelectorAll<HTMLElement>('.database-health__store'))
      .find(store => store.textContent?.includes('Notification center'))!;
    expect(notificationCenter.querySelector('[data-store="notificationCenter"]')).not.toBeNull();
    expect(notificationCenter.textContent).toMatch(/Healthy/);
    expect(notificationCenter.textContent).toMatch(/1 pending notification action/);
    expect(notificationCenter.textContent).toMatch(/4,145 events/);
    expect(notificationCenter.querySelector('summary')?.textContent).toBe('Technical details');
    expect(notificationCenter.querySelector('.database-health__integrity-summary')?.textContent).toBe('Integrity issues 0 · Foreign-key issues 0');

    const missing = controller.databaseHealthStoresTarget.querySelectorAll<HTMLElement>('.database-health__store')[3];
    expect(missing.textContent).toMatch(/Not created/);
    expect(missing.textContent).not.toMatch(/Not checked/);
  });

  it('keeps repair affordances out of inventory and exposes them only after a full attention check', async () => {
    const controller = healthController();
    const damaged = report({ storageMode: 'legacy', stores: report().stores.map(store => store.id === 'notificationCenter' ? {
      ...store, check: { ...store.check, state: 'attention' as const }, repair: { kind: 'repairNotificationCenter' as const, canPrepareRepair: true, reason: null, duplicateDiagnostics: 2, confirmationId: 'opaque' },
    } : store) });
    vi.mocked(invoke).mockResolvedValueOnce(damaged).mockResolvedValueOnce(damaged);
    await controller.loadDatabaseHealth();
    expect(controller.databaseHealthStoresTarget.textContent).not.toContain('Repair Notification Center');
    await controller.checkDatabaseHealth();
    expect(controller.databaseHealthStoresTarget.textContent).toContain('Repair Notification Center');
    expect(controller.databaseHealthCheckBtnTarget.textContent).toBe('Check again');
  });

  it('redacts raw bridge failures and clears stale repair content after a failed check', async () => {
    const controller = healthController();
    controller.databaseHealthStoresTarget.textContent = '/private/vault SELECT * FROM secret Repair Notification Center';
    vi.mocked(invoke).mockRejectedValue({ message: '/private/vault SELECT * FROM secret' });
    await controller.checkDatabaseHealth();
    expect(controller.databaseHealthErrorTarget.textContent).not.toContain('/private/vault');
    expect(controller.databaseHealthStoresTarget.textContent).toBe('');
    expect(controller.databaseHealthCopyBtnTarget.disabled).toBe(true);
  });

  it('shows unsupported full-check guidance without automatic repair in both storage modes', async () => {
    const unsupported = (storageMode: 'legacy' | 'portable') => report({ storageMode, stores: report().stores.map(store => store.id === 'notificationCenter' ? {
      ...store,
      check: { ...store.check, state: 'attention' as const, message: 'database is locked' },
      repair: { kind: 'none' as const, canPrepareRepair: false, reason: 'pending notification work', duplicateDiagnostics: 0, confirmationId: null },
    } : store) });
    const legacy = healthController();
    vi.mocked(invoke).mockResolvedValueOnce(unsupported('legacy'));
    await legacy.checkDatabaseHealth();
    expect(legacy.databaseHealthGuidanceTarget.hidden).toBe(false);
    expect(legacy.databaseHealthGuidanceTarget.textContent).toMatch(/no automatic repair/i);
    expect(legacy.databaseHealthStoresTarget.textContent).not.toMatch(/Repair Notification Center/);
    expect(legacy.databaseHealthStoresTarget.textContent).toMatch(/busy/i);

    const portable = healthController();
    vi.mocked(invoke).mockResolvedValueOnce(unsupported('portable'));
    await portable.checkDatabaseHealth();
    expect(portable.databaseHealthGuidanceTarget.hidden).toBe(false);
    expect(portable.databaseHealthGuidanceTarget.textContent).not.toMatch(/pause external file sync/i);
  });

  it('confirms notification repair, reports its private backup receipt, and rechecks', async () => {
    HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
    HTMLDialogElement.prototype.close = function close() { this.open = false; this.dispatchEvent(new Event('close')); };
    const host = document.createElement('div'); host.id = 'modal-root'; document.body.append(host);
    const controller = healthController();
    const damagedStore = { ...report().stores[1], check: { ...report().stores[1].check, state: 'attention' as const }, repair: { kind: 'repairNotificationCenter' as const, canPrepareRepair: true, reason: null, duplicateDiagnostics: 2, confirmationId: 'opaque' } };
    Object.assign(controller, { databaseHealthSnapshot: report({ storageMode: 'legacy' }), databaseHealthHasFullCheck: true });
    vi.mocked(invoke)
      .mockResolvedValueOnce({ repaired: true, duplicateDiagnosticsRemoved: 2, backupLocation: "Jin's private local recovery folder", backupCreatedAt: '2026-07-01T10:06:00Z', validation: { integrityOk: true, foreignKeyViolations: 0 } })
      .mockResolvedValueOnce(report());
    (controller as unknown as { confirmNotificationCenterRepair(store: typeof damagedStore): void }).confirmNotificationCenterRepair(damagedStore);
    const dialog = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1)!;
    const checkbox = dialog.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (checkbox) { checkbox.checked = true; checkbox.dispatchEvent(new Event('change')); }
    dialog.querySelector<HTMLButtonElement>('.btn-danger')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(controller.databaseHealthResultTarget.textContent).toMatch(/2 duplicate diagnostic records removed/i);
    expect(controller.databaseHealthResultTarget.textContent).toMatch(/private local recovery folder/i);
    expect(controller.databaseHealthCheckBtnTarget.textContent).toBe('Check again');
  });

  it('renders returned damage and preserves its exact queued response through repair and recheck', async () => {
    HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
    HTMLDialogElement.prototype.close = function close() { this.open = false; this.dispatchEvent(new Event('close')); };
    const host = document.createElement('div'); host.id = 'modal-root'; document.body.append(host);
    const returned = report({ storageMode: 'legacy', stores: report().stores.map(store => store.id === 'notificationCenter' ? {
      ...store,
      check: { ...store.check, state: 'attention' as const },
      repair: {
        kind: 'repairNotificationCenter' as const, canPrepareRepair: true, reason: null,
        duplicateDiagnostics: 2, confirmationId: 'opaque', pendingRecovery: true,
        queuedResponseCount: 1,
        recurrence: { state: 'returned' as const, repairedAt: '2026-07-01T09:00:00Z', detectedAt: '2026-07-01T10:05:00Z' },
      },
    } : store) });
    const healthy = report({ storageMode: 'legacy', stores: report().stores.map(store => store.id === 'notificationCenter' ? {
      ...store,
      repair: { ...store.repair, pendingRecovery: true, queuedResponseCount: 1, recurrence: { state: 'none' as const } },
    } : store) });
    const controller = healthController();
    vi.mocked(invoke)
      .mockResolvedValueOnce(returned)
      .mockResolvedValueOnce({ repaired: true, duplicateDiagnosticsRemoved: 2, backupLocation: "Jin's private local recovery folder", backupCreatedAt: '2026-07-01T10:06:00Z', queuedResponsesPreserved: 1, recurrenceReceiptRecorded: true, validation: { integrityOk: true, foreignKeyViolations: 0 } })
      .mockResolvedValueOnce(healthy);
    await controller.checkDatabaseHealth();
    expect(controller.databaseHealthStoresTarget.textContent).toMatch(/Previously repaired damage is present again/i);
    expect(controller.databaseHealthStoresTarget.textContent).toMatch(/1 queued calendar response will remain queued/i);
    expect(controller.databaseHealthStoresTarget.textContent).not.toContain('opaque');
    const repair = controller.databaseHealthStoresTarget.querySelector<HTMLButtonElement>('button')!;
    repair.click();
    const dialog = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1)!;
    expect(dialog.textContent).toMatch(/will remain queued/i);
    dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    dialog.querySelector<HTMLButtonElement>('.btn-danger')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(controller.databaseHealthStoresTarget.textContent).not.toMatch(/Previously repaired damage is present again/i);
    expect(controller.databaseHealthStoresTarget.textContent).toMatch(/1 queued calendar response will remain queued/i);
    expect(controller.databaseHealthResultTarget.textContent).toMatch(/1 queued calendar response remains queued/i);
    expect(controller.databaseHealthResultTarget.textContent).toMatch(/local repair receipt/i);
  });

  it('explains unmatched pending work without exposing the backend reason or offering an RSVP retry', async () => {
    const controller = healthController();
    const blocked = report({ stores: report().stores.map(store => store.id === 'notificationCenter' ? {
      ...store,
      check: { ...store.check, state: 'attention' as const },
      repair: { kind: 'repairNotificationCenter' as const, canPrepareRepair: false, reason: 'queued response payload did not match', duplicateDiagnostics: 0, confirmationId: null },
    } : store) });
    vi.mocked(invoke).mockResolvedValueOnce(blocked);
    await controller.checkDatabaseHealth();
    expect(controller.databaseHealthStoresTarget.textContent).toMatch(/could not match local notification and calendar work safely/i);
    expect(controller.databaseHealthStoresTarget.textContent).toMatch(/Do not resend an RSVP/i);
    expect(controller.databaseHealthStoresTarget.textContent).not.toContain('payload did not match');
  });

  it('explains the known unsafe diagnostic-history refusal without exposing other backend reasons', async () => {
    const controller = healthController();
    const historyBlocked = report({ stores: report().stores.map(store => store.id === 'notificationCenter' ? {
      ...store,
      check: { ...store.check, state: 'attention' as const },
      repair: { kind: 'repairNotificationCenter' as const, canPrepareRepair: false, reason: 'Jin cannot safely merge this notification diagnostic history. Keep originals and backups, then copy this report for support.', duplicateDiagnostics: 0, confirmationId: null },
    } : store) });
    vi.mocked(invoke).mockResolvedValueOnce(historyBlocked);
    await controller.checkDatabaseHealth();
    expect(controller.databaseHealthStoresTarget.textContent).toMatch(/cannot safely merge this notification diagnostic history/i);
    expect(controller.databaseHealthStoresTarget.textContent).toMatch(/copy this report for support/i);

    const generic = healthController();
    const rawReason = report({ stores: report().stores.map(store => store.id === 'notificationCenter' ? {
      ...store,
      check: { ...store.check, state: 'attention' as const },
      repair: { kind: 'repairNotificationCenter' as const, canPrepareRepair: false, reason: '/private/vault raw diagnostic payload', duplicateDiagnostics: 0, confirmationId: null },
    } : store) });
    vi.mocked(invoke).mockResolvedValueOnce(rawReason);
    await generic.checkDatabaseHealth();
    expect(generic.databaseHealthStoresTarget.textContent).toMatch(/No automatic repair is available/i);
    expect(generic.databaseHealthStoresTarget.textContent).not.toContain('/private/vault');
  });

  it('keeps migration steps explicit: blocked previews do not choose or copy, and verified copies switch only on a separate action', async () => {
    HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
    HTMLDialogElement.prototype.close = function close() { this.open = false; this.dispatchEvent(new Event('close')); };
    const host = document.createElement('div'); host.id = 'modal-root'; document.body.append(host);
    const blocked = migrationController();
    vi.mocked(invoke).mockResolvedValueOnce('/fixture/blocked-folder').mockResolvedValueOnce({ ...migrationPreview(), canPrepareMigration: false, confirmationId: null, reason: 'pending outbox work' });
    await blocked.choosePortableMigrationDestination();
    expect(blocked.portableMigrationChooseBtnTarget.hidden).toBe(false);
    expect(blocked.portableMigrationRunBtnTarget.hidden).toBe(true);
    expect(blocked.portableMigrationSummaryTarget.textContent).toMatch(/pending outbox/i);

    const controller = migrationController();
    vi.mocked(invoke)
      .mockResolvedValueOnce('/fixture/empty-folder')
      .mockResolvedValueOnce(migrationPreview())
      .mockResolvedValueOnce({ migrated: true, restartRequired: true, canonicalFiles: 34, credentialsNeedReconnect: true, completedAt: '2026-07-01T10:07:00Z' })
      .mockResolvedValueOnce(undefined);
    await controller.choosePortableMigrationDestination();
    expect(controller.portableMigrationExclusionsGroupTarget.hidden).toBe(false);
    expect(controller.portableMigrationExclusionsGroupTarget.textContent).toMatch(/Excluded from the copy/i);
    expect(controller.portableMigrationExclusionsGroupTarget.textContent).toMatch(/credentials/i);
    expect(controller.portableMigrationRunBtnTarget.hidden).toBe(false);
    controller.confirmPortableMigration();
    const dialog = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1)!;
    const checkbox = dialog.querySelector<HTMLInputElement>('input[type="checkbox"]');
    checkbox!.checked = true; checkbox!.dispatchEvent(new Event('change'));
    dialog.querySelector<HTMLButtonElement>('.btn-primary')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(controller.portableMigrationStatusTarget.textContent).toMatch(/copied and verified/i);
    expect(controller.portableMigrationStatusTarget.textContent).toMatch(/not switched/i);
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith('switch_verified_portable_workspace', expect.anything());
    await controller.switchToPortableMigration();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith('switch_verified_portable_workspace', { path: '/fixture/empty-folder' });
  });

  it('leaves cancellation inert and reports a failed explicit switch without changing the current workspace', async () => {
    const cancelled = migrationController();
    (cancelled as unknown as { renderPortableMigration(mode: 'legacy'): void }).renderPortableMigration('legacy');
    const callsBeforeCancel = vi.mocked(invoke).mock.calls.length;
    vi.mocked(invoke).mockResolvedValueOnce(null);
    await cancelled.choosePortableMigrationDestination();
    expect(vi.mocked(invoke).mock.calls).toHaveLength(callsBeforeCancel + 1);
    expect(cancelled.portableMigrationRunBtnTarget.hidden).toBe(true);

    const switchFailure = migrationController();
    Object.assign(switchFailure, { portableMigrationPreparedDestination: '/fixture/verified-folder' });
    vi.mocked(invoke).mockRejectedValueOnce({ message: 'do not expose this path' });
    await switchFailure.switchToPortableMigration();
    expect(switchFailure.portableMigrationErrorTarget.textContent).toMatch(/original workspace stays selected/i);
    expect(switchFailure.portableMigrationErrorTarget.textContent).not.toContain('/fixture/verified-folder');
  });

  it('requires a fresh preview after a failed copy and never switches from the consumed plan', async () => {
    HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
    HTMLDialogElement.prototype.close = function close() { this.open = false; this.dispatchEvent(new Event('close')); };
    const host = document.createElement('div'); host.id = 'modal-root'; document.body.append(host);
    const controller = migrationController();
    vi.mocked(invoke)
      .mockResolvedValueOnce('/fixture/empty-folder')
      .mockResolvedValueOnce(migrationPreview())
      .mockRejectedValueOnce({ message: '/private/unsafe/secret' });
    await controller.choosePortableMigrationDestination();
    controller.confirmPortableMigration();
    const dialog = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1)!;
    dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    dialog.querySelector<HTMLButtonElement>('.btn-primary')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(controller.portableMigrationStatusTarget.textContent).toMatch(/Copy did not complete/i);
    expect(controller.portableMigrationErrorTarget.textContent).toMatch(/new preview/i);
    expect(controller.portableMigrationErrorTarget.textContent).not.toContain('/private/unsafe/secret');
    expect(controller.portableMigrationRunBtnTarget.hidden).toBe(true);
    expect(controller.portableMigrationSwitchBtnTarget.hidden).toBe(true);
    await controller.switchToPortableMigration();
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith('switch_verified_portable_workspace', expect.anything());
  });

  it('distinguishes a verified copy whose local runtime could not be prepared', async () => {
    HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
    HTMLDialogElement.prototype.close = function close() { this.open = false; this.dispatchEvent(new Event('close')); };
    const host = document.createElement('div'); host.id = 'modal-root'; document.body.append(host);
    const controller = migrationController();
    vi.mocked(invoke)
      .mockResolvedValueOnce('/fixture/empty-folder')
      .mockResolvedValueOnce(migrationPreview())
      .mockRejectedValueOnce({ code: 1, kind: 'other', message: 'The files were verified and copied, but Jin could not prepare the local index. Your original workspace is still selected.', retriable: false });
    await controller.choosePortableMigrationDestination();
    controller.confirmPortableMigration();
    const dialog = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1)!;
    dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    dialog.querySelector<HTMLButtonElement>('.btn-primary')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(controller.portableMigrationErrorTarget.textContent).toMatch(/verified and copied/i);
    expect(controller.portableMigrationErrorTarget.textContent).toMatch(/open the verified copy from Files & backups/i);
    expect(controller.portableMigrationErrorTarget.textContent).toMatch(/original workspace is still selected/i);
    expect(controller.portableMigrationSwitchBtnTarget.hidden).toBe(true);
  });
});

describe('database health deterministic fixture', () => {
  function fixture(scenario?: string, refuseRepair = false) {
    const source = readFileSync(resolve(process.cwd(), 'tools/tauri-fixture-init.js'), 'utf8');
    const dom = new JSDOM('', { url: 'http://127.0.0.1:1420', runScripts: 'outside-only' });
    if (scenario) dom.window.localStorage.setItem('jin.fixture.databaseHealthScenario', scenario);
    if (refuseRepair) dom.window.localStorage.setItem('jin.fixture.databaseHealthRefuseRepair', 'true');
    dom.window.eval(source);
    return (dom.window as unknown as { __TAURI_INTERNALS__: { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> } }).__TAURI_INTERNALS__;
  }

  it('exposes healthy, damaged, unavailable, repaired, and failed states without a vault', async () => {
    await expect(fixture().invoke('database_health')).resolves.toMatchObject({ storageMode: 'portable' });
    await expect(fixture('damaged').invoke('check_database_health')).resolves.toMatchObject({ stores: expect.arrayContaining([expect.objectContaining({ id: 'notificationCenter', check: expect.objectContaining({ state: 'attention' }), repair: expect.objectContaining({ kind: 'repairNotificationCenter', duplicateDiagnostics: 2 }) })]) });
    await expect(fixture('disabled').invoke('database_health')).resolves.toMatchObject({ stores: expect.arrayContaining([expect.objectContaining({ id: 'reminderState', presence: 'unavailable' })]) });
    await expect(fixture('repaired').invoke('check_database_health')).resolves.toMatchObject({ stores: expect.arrayContaining([expect.objectContaining({ id: 'index', check: expect.objectContaining({ state: 'ok' }) })]) });
    await expect(fixture('error').invoke('database_health')).rejects.toMatchObject({ retriable: true });
  });

  it('models repair refusal and a repaired follow-up check without exposing a backup path', async () => {
    const bridge = fixture('damaged');
    await expect(bridge.invoke('repair_notification_center', { confirmationId: 'fixture-notification-repair' })).resolves.toMatchObject({
      repaired: true, duplicateDiagnosticsRemoved: 2, backupLocation: "Jin's private local recovery folder",
    });
    await expect(bridge.invoke('check_database_health')).resolves.toMatchObject({
      stores: expect.arrayContaining([expect.objectContaining({ id: 'notificationCenter', check: expect.objectContaining({ state: 'ok' }) })]),
    });
    await expect(fixture('damaged', true).invoke('repair_notification_center', { confirmationId: 'fixture-notification-repair' })).rejects.toMatchObject({ retriable: true });
  });

  it('models returned damage with a preserved queued response and local-only migration blockers', async () => {
    await expect(fixture('reintroduced').invoke('check_database_health')).resolves.toMatchObject({
      stores: expect.arrayContaining([
        expect.objectContaining({ id: 'notificationCenter', repair: expect.objectContaining({ pendingRecovery: true, queuedResponseCount: 1, recurrence: expect.objectContaining({ state: 'returned' }) }) }),
        expect.objectContaining({ id: 'syncState', statistics: expect.arrayContaining([expect.objectContaining({ id: 'pendingCalendarOperations', value: 1 })]) }),
      ]),
    });
    await expect(fixture('reintroduced').invoke('preview_portable_migration', { destination: '/fixture/empty' })).resolves.toMatchObject({ canPrepareMigration: false, confirmationId: null });
    await expect(fixture('migration-ready').invoke('preview_portable_migration', { destination: '/fixture/empty' })).resolves.toMatchObject({ canPrepareMigration: true, sourcePreserved: true, credentialsNeedReconnect: true });
    await expect(fixture('migration-blocked').invoke('preview_portable_migration', { destination: '/fixture/empty' })).resolves.toMatchObject({ canPrepareMigration: false, confirmationId: null });
    await expect(fixture('migration-fail').invoke('migrate_to_portable_workspace', { destination: '/fixture/empty', confirmationId: 'fixture-portable-migration' })).rejects.toMatchObject({ retriable: true });
    await expect(fixture('migration-switch-fail').invoke('switch_verified_portable_workspace', { path: '/fixture/portable' })).rejects.toMatchObject({ retriable: false });
  });
});
