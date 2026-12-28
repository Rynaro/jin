/**
 * SettingsController — Stimulus controller for the Sync & Settings view (GUI-S7).
 *
 * Data flow:
 *   connect() → list_google_accounts() + app_config()
 *   runSync() → run_sync() → renderSyncResult() | renderSyncError()
 *   submitExport() → export_files(dest, force) → renderExportResult() | renderExportError()
 *
 * Appearance & accessibility:
 *   Controls in this section dispatch directly to AppearanceController (data-action
 *   "click->appearance#setLight" etc. on <body>). SettingsController only READS
 *   persisted prefs to initialize the control states on connect — it never
 *   reimplements appearance logic.
 *
 * Connect pattern: data-controller="settings" on the Settings <section>.
 *
 * Targets:
 *   (Google Calendar accounts)
 *   googleAccountsList, googleAccountAliasInput, googleAccountsError
 *   (sync)
 *   syncBtn, syncLoadingState, syncResultDisplay
 *   syncPulled, syncPushed, syncConflicts, syncResolved, syncStatus
 *   syncAuditLink, syncResolvedNotice, syncError
 *   (export)
 *   exportDestInput, exportForceToggle, exportBtn
 *   exportLoadingState, exportResultDisplay
 *   exportFileCount, exportDestDisplay, exportAuditIncluded, exportError
 *   (app info)
 *   infoRootPath, infoDisplayTz, infoCalendarId, infoSchemaVersion
 *   (appearance — for initialization only; actions go to AppearanceController)
 *   appearanceLight, appearanceDark, appearanceAuto
 *   reduceTransparencyToggle, increaseContrastToggle, reduceMotionToggle
 *   textSizeRange
 *
 * Actions wired in HTML:
 *   settings#addGoogleAccount — "Add account" button
 *   settings#runSync          — "Sync Now" button
 *   settings#submitExport     — "Export" button
 */

import { Controller } from '@hotwired/stimulus';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import {
  runSync, calendarSyncActivity, exportFiles, appConfig, setTimezones, chooseExistingVaultFolder, switchStoreRoot, switchVerifiedPortableWorkspace, closeStoreRoot, workspaceStatus, refreshWorkspaceProjection, openWorkspaceFolder, openExternalUrl, databaseHealth, checkDatabaseHealth, repairNotificationCenter, rebuildDatabaseIndex, previewPortableMigration, migrateToPortableWorkspace,
  listGoogleAccounts, addGoogleAccount, connectNewGoogleAccount, importGoogleClientJson, googleClientConfigured, googleOAuthModeStatus, setGoogleOAuthMode, renameGoogleAccount,
  connectGoogleAccount, cancelGoogleConnection, disconnectGoogleAccount, refreshGoogleCalendars, setGoogleCalendarEnabled,
  listQuarantinedSyncOperations, reviewQuarantinedSyncOperation, syncCalendarEvent,
  notificationStatus, requestNotificationPermission, invitationNotificationsEnabled, setInvitationNotificationsEnabled,
  openNotificationSettings, sendTestNotification,
} from '../invoke';
import type { CalendarSyncActivityDto, DatabaseHealthReportDto, DatabaseStoreHealthDto, DatabaseStoreId, GoogleAccountDto, GoogleOAuthModeStatusDto, NotificationStatusDto, PortableMigrationPreviewDto, QuarantinedSyncOperationDto, WorkspaceStatusDto } from '../types/dto';
import { isJinErrorDto, toSyntheticErrorDto } from '../types/error';
import {
  formatSyncResult, formatCalendarPauseReason,
  formatSyncError,
  isCalendarSyncBusyError,
  formatExportResult,
  formatExportError,
  isExportDestCollision,
} from '../lib/settings/transform';
import {
  type SettingsSyncElements,
  type SettingsExportElements,
  type SettingsInfoElements,
  type SettingsAppearanceElements,
  renderSyncIdle,
  renderSyncLoading,
  renderSyncResult,
  renderSyncError,
  renderExportLoading,
  renderExportResult,
  renderExportError,
  renderAppInfo,
  initAppearanceControls,
  textSizeIndex,
  textSizeLabel,
} from '../lib/settings/render';
import { DYNAMIC_TYPE_STEPS, loadPrefs } from '../lib/appearance/state';
import { loadNotesExplorerView, saveNotesExplorerView, NOTES_EXPLORER_VIEW_CHANGED, type NotesExplorerView } from '../lib/notes/explorerPrefs';
import { initIcons } from '../lib/icons';
import {
  eventLocaleOptions,
  eventMessage,
  loadEventLocalePreference,
  resolveEventLocale,
  saveEventLocalePreference,
  type EventMessageKey,
} from '../lib/events/locale';
import { createJinColorPicker, type JinColorPicker } from '../lib/ui/color_picker';
import { createJinCheckbox } from '../lib/ui/checkbox';
import { enhanceTimezonePicker } from '../lib/timezones/picker';
import {
  calendarColor,
  googleCalendarKey,
  JIN_CALENDAR_KEY,
  loadCalendarColors,
  saveCalendarColor,
} from '../lib/calendar/colors';
import {
  applySettingsPane,
  isSettingsPaneKey,
  loadSettingsPane,
  saveSettingsPane,
} from '../lib/settings/navigation';
import { checkLabel, databaseHealthReportText, formatBytes, reportOverview, statisticCountText, statisticLabel, storeSummary } from '../lib/settings/database_health';
import { ConfirmDialog } from '../lib/ui/confirm_dialog';

interface GoogleInitialPullFinished {
  attempt_id: string;
  account_id: string;
  status: 'ok' | 'partial' | 'error';
}

const DATABASE_STORE_ICONS: Record<DatabaseStoreId, string> = {
  index: 'search',
  notificationCenter: 'bell',
  reminderState: 'clock',
  syncState: 'cloud',
};

const DATABASE_HEALTH_ICONS = {
  ok: 'check',
  attention: 'alert-triangle',
  unavailable: 'alert-circle',
  notChecked: 'circle',
} as const;

export default class SettingsController extends Controller {
  // ── Targets ───────────────────────────────────────────────────────────────

  static targets = [
    'settingsNavItem',
    'settingsPane',
    'settingsWorkspace',
    // Sync
    'syncBtn',
    'syncLoadingState',
    'syncResultDisplay',
    'syncPulled',
    'syncPushed',
    'syncConflicts',
    'syncResolved',
    'syncStatus',
    'syncAuditLink',
    'syncResolvedNotice',
    'syncError',
    // Export
    'exportDestInput',
    'exportForceToggle',
    'exportBtn',
    'exportLoadingState',
    'exportResultDisplay',
    'exportFileCount',
    'exportDestDisplay',
    'exportAuditIncluded',
    'exportVerified',
    'exportError',
    // App info
    'infoRootPath',
    'infoDisplayTz',
    'timezoneInput', 'comparisonTimezoneOneInput', 'comparisonTimezoneTwoInput', 'useDeviceTimezoneBtn', 'saveTimezonesBtn', 'timezonesStatus', 'timezonesError',
    'infoCalendarId',
    'infoSchemaVersion',
    // Store root (P1 sovereignty)
    'changeStoreFolderBtn',
    'changeStoreFolderStatus', 'closeStoreBtn',
    'workspaceStatus', 'workspaceCheckedAt', 'workspaceFileCount', 'workspaceMessage', 'workspaceMode', 'workspaceConflictGuidance',
    'workspaceConflicts', 'workspaceCheckBtn', 'workspaceRefreshBtn', 'workspaceOpenBtn',
    'workspaceActivity', 'workspaceActivitySection',
    // Database health
    'databaseHealthStatus', 'databaseHealthCheckedAt', 'databaseHealthScope', 'databaseHealthMessage',
    'databaseHealthStores', 'databaseHealthCheckBtn', 'databaseHealthCopyBtn', 'databaseHealthResult',
    'databaseHealthError', 'databaseHealthGuidance', 'portableMigration', 'portableMigrationSummary', 'portableMigrationExclusions', 'portableMigrationExclusionsGroup', 'portableMigrationStatus', 'portableMigrationError', 'portableMigrationPreviewBtn', 'portableMigrationChooseBtn', 'portableMigrationRunBtn', 'portableMigrationSwitchBtn',
    // Appearance (init-only)
    'appearanceLight',
    'appearanceDark',
    'appearanceAuto',
    'reduceTransparencyToggle',
    'increaseContrastToggle',
    'reduceMotionToggle',
    'textSizeRange',
    'textSizeSelect', 'textSizeValue', 'textSizeDefault',
    'notesList', 'notesCards',
    'eventLocaleSelect',
    'jinCalendarColorPicker',
    'googleAccountsList',
    'googleAccountAliasInput',
    'connectGoogleCalendarBtn',
    'cancelGoogleConnectionBtn',
    'googleAccountsStatus',
    'googleClientSetupHint',
    'googleComfortModeBtn', 'googleSovereignModeBtn', 'googleOAuthModeDescription',
    'googleInitialSyncRetryBtn',
    'googleSetupDetails',
    'googleAccountsError',
    'quarantinedOperationsList',
    'quarantinedOperationsError',
    'notificationLoading', 'notificationStatus', 'notificationReason',
    'notificationAllowBtn', 'notificationSettingsBtn', 'notificationTestBtn', 'notificationCheckBtn',
    'notificationResult', 'notificationError',
    'invitationNotificationsToggle',
  ];

  declare settingsNavItemTargets: HTMLElement[];
  declare settingsPaneTargets: HTMLElement[];
  declare settingsWorkspaceTarget: HTMLElement;

  declare syncBtnTarget: HTMLButtonElement;
  declare syncLoadingStateTarget: HTMLElement;
  declare syncResultDisplayTarget: HTMLElement;
  declare syncPulledTarget: HTMLElement;
  declare syncPushedTarget: HTMLElement;
  declare syncConflictsTarget: HTMLElement;
  declare syncResolvedTarget: HTMLElement;
  declare syncStatusTarget: HTMLElement;
  declare syncAuditLinkTarget: HTMLAnchorElement;
  declare syncResolvedNoticeTarget: HTMLElement;
  declare syncErrorTarget: HTMLElement;
  declare readonly hasSyncBtnTarget: boolean;

  declare exportDestInputTarget: HTMLInputElement;
  declare exportForceToggleTarget: HTMLInputElement;
  declare exportBtnTarget: HTMLButtonElement;
  declare exportLoadingStateTarget: HTMLElement;
  declare exportResultDisplayTarget: HTMLElement;
  declare exportFileCountTarget: HTMLElement;
  declare exportDestDisplayTarget: HTMLElement;
  declare exportAuditIncludedTarget: HTMLElement;
  declare exportVerifiedTarget: HTMLElement;
  declare exportErrorTarget: HTMLElement;

  declare infoRootPathTarget: HTMLElement;
  declare infoDisplayTzTarget: HTMLElement;
  declare timezoneInputTarget: HTMLInputElement;
  declare comparisonTimezoneOneInputTarget: HTMLInputElement;
  declare comparisonTimezoneTwoInputTarget: HTMLInputElement;
  declare useDeviceTimezoneBtnTarget: HTMLButtonElement;
  declare saveTimezonesBtnTarget: HTMLButtonElement;
  declare timezonesStatusTarget: HTMLElement;
  declare timezonesErrorTarget: HTMLElement;
  declare infoCalendarIdTarget: HTMLElement;
  declare infoSchemaVersionTarget: HTMLElement;

  declare changeStoreFolderBtnTarget: HTMLButtonElement;
  declare changeStoreFolderStatusTarget: HTMLElement;
  declare closeStoreBtnTarget: HTMLButtonElement;

  declare workspaceStatusTarget: HTMLElement;
  declare workspaceCheckedAtTarget: HTMLElement;
  declare workspaceFileCountTarget: HTMLElement;
  declare workspaceMessageTarget: HTMLElement;
  declare workspaceModeTarget: HTMLElement;
  declare workspaceConflictGuidanceTarget: HTMLElement;
  declare workspaceConflictsTarget: HTMLElement;
  declare workspaceCheckBtnTarget: HTMLButtonElement;
  declare workspaceRefreshBtnTarget: HTMLButtonElement;
  declare workspaceOpenBtnTarget: HTMLButtonElement;
  declare workspaceActivityTarget: HTMLElement;
  declare workspaceActivitySectionTarget: HTMLElement;
  declare readonly hasWorkspaceStatusTarget: boolean;

  declare databaseHealthStatusTarget: HTMLElement;
  declare databaseHealthCheckedAtTarget: HTMLElement;
  declare databaseHealthScopeTarget: HTMLElement;
  declare databaseHealthMessageTarget: HTMLElement;
  declare databaseHealthStoresTarget: HTMLElement;
  declare databaseHealthCheckBtnTarget: HTMLButtonElement;
  declare databaseHealthCopyBtnTarget: HTMLButtonElement;
  declare databaseHealthResultTarget: HTMLElement;
  declare databaseHealthErrorTarget: HTMLElement;
  declare databaseHealthGuidanceTarget: HTMLElement;
  declare portableMigrationTarget: HTMLElement;
  declare portableMigrationSummaryTarget: HTMLElement;
  declare portableMigrationExclusionsTarget: HTMLElement;
  declare portableMigrationExclusionsGroupTarget: HTMLElement;
  declare portableMigrationStatusTarget: HTMLElement;
  declare portableMigrationErrorTarget: HTMLElement;
  declare portableMigrationPreviewBtnTarget: HTMLButtonElement;
  declare portableMigrationChooseBtnTarget: HTMLButtonElement;
  declare portableMigrationRunBtnTarget: HTMLButtonElement;
  declare portableMigrationSwitchBtnTarget: HTMLButtonElement;
  declare readonly hasPortableMigrationTarget: boolean;
  declare readonly hasDatabaseHealthStatusTarget: boolean;

  declare appearanceLightTarget: HTMLElement;
  declare appearanceDarkTarget: HTMLElement;
  declare appearanceAutoTarget: HTMLElement;
  declare reduceTransparencyToggleTarget: HTMLInputElement;
  declare increaseContrastToggleTarget: HTMLInputElement;
  declare reduceMotionToggleTarget: HTMLInputElement;
  declare textSizeRangeTarget: HTMLInputElement;
  declare textSizeSelectTarget: HTMLSelectElement;
  declare textSizeValueTarget: HTMLElement;
  declare textSizeDefaultTarget: HTMLButtonElement;
  declare notesListTarget: HTMLButtonElement;
  declare notesCardsTarget: HTMLButtonElement;
  declare eventLocaleSelectTarget: HTMLSelectElement;
  declare readonly hasEventLocaleSelectTarget: boolean;
  declare jinCalendarColorPickerTarget: HTMLElement;
  declare readonly hasJinCalendarColorPickerTarget: boolean;
  declare googleAccountsListTarget: HTMLElement;
  declare googleAccountAliasInputTarget: HTMLInputElement;
  declare googleAccountsErrorTarget: HTMLElement;
  declare readonly hasGoogleAccountsListTarget: boolean;
  declare readonly hasGoogleAccountAliasInputTarget: boolean;
  declare connectGoogleCalendarBtnTarget: HTMLButtonElement;
  declare readonly hasConnectGoogleCalendarBtnTarget: boolean;
  declare cancelGoogleConnectionBtnTarget: HTMLButtonElement;
  declare readonly hasCancelGoogleConnectionBtnTarget: boolean;
  declare googleAccountsStatusTarget: HTMLElement;
  declare readonly hasGoogleAccountsStatusTarget: boolean;
  declare googleClientSetupHintTarget: HTMLElement;
  declare readonly hasGoogleClientSetupHintTarget: boolean;
  declare googleComfortModeBtnTarget: HTMLButtonElement;
  declare readonly hasGoogleComfortModeBtnTarget: boolean;
  declare googleSovereignModeBtnTarget: HTMLButtonElement;
  declare readonly hasGoogleSovereignModeBtnTarget: boolean;
  declare googleOAuthModeDescriptionTarget: HTMLElement;
  declare readonly hasGoogleOAuthModeDescriptionTarget: boolean;
  declare googleInitialSyncRetryBtnTarget: HTMLButtonElement;
  declare readonly hasGoogleInitialSyncRetryBtnTarget: boolean;
  declare googleSetupDetailsTarget: HTMLDetailsElement;
  declare readonly hasGoogleSetupDetailsTarget: boolean;
  declare readonly hasGoogleAccountsErrorTarget: boolean;
  declare quarantinedOperationsListTarget: HTMLElement;
  declare quarantinedOperationsErrorTarget: HTMLElement;
  declare readonly hasQuarantinedOperationsListTarget: boolean;
  declare readonly hasQuarantinedOperationsErrorTarget: boolean;
  declare notificationLoadingTarget: HTMLElement;
  declare notificationStatusTarget: HTMLElement;
  declare notificationReasonTarget: HTMLElement;
  declare notificationAllowBtnTarget: HTMLButtonElement;
  declare notificationSettingsBtnTarget: HTMLButtonElement;
  declare notificationTestBtnTarget: HTMLButtonElement;
  declare notificationCheckBtnTarget: HTMLButtonElement;
  declare notificationResultTarget: HTMLElement;
  declare notificationErrorTarget: HTMLElement;
  declare invitationNotificationsToggleTarget: HTMLInputElement;

  private readonly refreshNotificationsOnFocus = (): void => { this.requestNotificationRefresh(); };
  private lastNotificationStatus: NotificationStatusDto | null = null;
  private notificationOperationGeneration = 0;
  private notificationActiveOperations = 0;
  private googleConnectionBusy = false;
  private googleOAuthModeChanging = false;
  private googleConnectionCheckingCredentials = false;
  private googleClientImporting = false;
  private googleClientConfiguredState: boolean | null = null;
  private googleOAuthMode: GoogleOAuthModeStatusDto | null = null;
  private pendingGoogleReconnectId: string | null = null;
  private googleConnectionAttemptId: string | null = null;
  private googleConnectionGeneration = 0;
  private googleConnectionCancelling = false;
  private googleConnectionBrowserStarted = false;
  /** Retained after OAuth resolves so its background import can update only this connection. */
  private googleInitialPullAttemptId: string | null = null;
  private googleInitialPullResult: GoogleInitialPullFinished['status'] | null = null;
  private googleInitialPullUnlisten: UnlistenFn | null = null;
  private googleInitialPullSubscriptionGeneration = 0;
  private calendarSyncActivity: CalendarSyncActivityDto = { running: false, revision: 0, kind: null };
  private calendarSyncActivityUnlisten: UnlistenFn | null = null;
  private calendarSyncActivitySubscriptionGeneration = 0;
  private workspaceOperationGeneration = 0;
  private databaseHealthOperationGeneration = 0;
  private databaseHealthSnapshot: DatabaseHealthReportDto | null = null;
  private databaseHealthHasFullCheck = false;
  private databaseHealthRepairDialog: ConfirmDialog | null = null;
  private portableMigrationPreview: PortableMigrationPreviewDto | null = null;
  private portableMigrationDestination: string | null = null;
  private portableMigrationPreparedDestination: string | null = null;
  private portableMigrationComplete = false;
  private portableMigrationDialog: ConfirmDialog | null = null;
  private exportCollisionDestination: string | null = null;
  private notificationRefreshQueued = false;
  private hasSuccessfulNotificationStatus = false;
  private notificationFocusTarget: HTMLButtonElement | null = null;

  async toggleInvitationNotifications(): Promise<void> {
    const enabled = this.invitationNotificationsToggleTarget.checked;
    this.invitationNotificationsToggleTarget.disabled = true;
    try {
      await setInvitationNotificationsEnabled(enabled);
      window.dispatchEvent(new CustomEvent('jin:notifications-changed'));
    }
    catch {
      this.invitationNotificationsToggleTarget.checked = !enabled;
      this.showNotificationError('Could not update invitation notifications.');
    } finally {
      this.invitationNotificationsToggleTarget.disabled = false;
    }
  }
  private readonly colorPickers = new Map<string, JinColorPicker>();

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  private readonly refreshGoogleState = (): void => { if (this.hasGoogleAccountsListTarget) void this.loadGoogleAccounts(); };
  private readonly refreshWorkspaceOnFocus = (): void => { if (this.hasWorkspaceStatusTarget && loadSettingsPane() === 'data-storage') void this.checkWorkspace(false); };
  private readonly refreshNotesLayout = (): void => { this.renderNotesLayout(loadNotesExplorerView()); };
  private readonly refreshTimezoneCopy = (): void => {
    const locale = resolveEventLocale();
    this.element.querySelectorAll<HTMLElement>('[data-calendar-timezones-copy]').forEach((element) => {
      const key = element.dataset.calendarTimezonesCopy;
      if (key) element.textContent = eventMessage(key as EventMessageKey, locale);
    });
  };

  activateSection(event: Event): void {
    const requested = (event as CustomEvent<{ id?: string | null }>).detail?.id;
    const targeted = isSettingsPaneKey(requested) ? requested : loadSettingsPane();
    applySettingsPane(this.settingsNavItemTargets, this.settingsPaneTargets, targeted);
    if (requested && isSettingsPaneKey(requested)) {
      this.settingsWorkspaceTarget.scrollTop = 0;
      saveSettingsPane(targeted);
    }
    this.refreshGoogleState();
    this.refreshAppearanceControls();
    this.refreshNotesLayout();
    if (this.hasQuarantinedOperationsListTarget) void this.loadQuarantinedOperations();
    if (this.hasWorkspaceStatusTarget && targeted === 'data-storage') void this.checkWorkspace(false);
    if (this.hasDatabaseHealthStatusTarget && targeted === 'database-health') void this.loadDatabaseHealth();
  }

  connect(): void {
    this.googleInitialPullSubscriptionGeneration += 1;
    applySettingsPane(
      this.settingsNavItemTargets,
      this.settingsPaneTargets,
      loadSettingsPane(),
    );

    void this.loadAppConfig();
    for (const input of [this.timezoneInputTarget, this.comparisonTimezoneOneInputTarget, this.comparisonTimezoneTwoInputTarget]) {
      enhanceTimezonePicker(input);
    }
    if (this.hasWorkspaceStatusTarget && this.isWorkspacePaneActive()) void this.checkWorkspace(false);
    if (this.hasDatabaseHealthStatusTarget && this.isDatabaseHealthPaneActive()) void this.loadDatabaseHealth();
    if (this.hasGoogleAccountsListTarget) void this.loadGoogleAccounts();
    if (this.hasQuarantinedOperationsListTarget) void this.loadQuarantinedOperations();
    void this.loadNotificationStatus();
    this.invitationNotificationsToggleTarget.disabled = true;
    void invitationNotificationsEnabled()
      .then(enabled => {
        this.invitationNotificationsToggleTarget.checked = enabled;
        this.invitationNotificationsToggleTarget.disabled = false;
      })
      .catch(() => {
        this.invitationNotificationsToggleTarget.checked = false;
        this.showNotificationError('Could not load invitation notification preference.');
      });
    window.addEventListener('focus', this.refreshNotificationsOnFocus);
    window.addEventListener('focus', this.refreshGoogleState);
    window.addEventListener('jin:google-state-changed', this.refreshGoogleState);
    void this.subscribeToGoogleInitialPulls();
    void this.subscribeToCalendarSyncActivity();
    window.addEventListener('focus', this.refreshWorkspaceOnFocus);
    window.addEventListener('jin:event-locale-changed', this.refreshTimezoneCopy);

    // Initialize appearance controls from persisted prefs
    this.populateTextSizeSelect();
    this.refreshAppearanceControls();
    this.refreshNotesLayout();
    window.addEventListener(NOTES_EXPLORER_VIEW_CHANGED, this.refreshNotesLayout);
    this.renderEventLocaleSelect();
    this.refreshTimezoneCopy();
    this.renderJinCalendarColorPicker();

    initIcons();
  }

  selectPane(event: Event): void {
    const item = event.currentTarget as HTMLElement | null;
    const pane = item?.dataset.settingsPaneKey;
    if (!isSettingsPaneKey(pane)) return;

    applySettingsPane(this.settingsNavItemTargets, this.settingsPaneTargets, pane);
    this.settingsWorkspaceTarget.scrollTop = 0;
    saveSettingsPane(pane);
    if (pane === 'data-storage' && this.hasWorkspaceStatusTarget) void this.checkWorkspace(false);
    if (pane === 'database-health' && this.hasDatabaseHealthStatusTarget) void this.loadDatabaseHealth();
    window.dispatchEvent(new CustomEvent('jin:sidebar-selection'));
  }

  disconnect(): void {
    this.googleInitialPullSubscriptionGeneration += 1;
    window.removeEventListener('focus', this.refreshNotificationsOnFocus);
    window.removeEventListener('focus', this.refreshGoogleState);
    window.removeEventListener('jin:google-state-changed', this.refreshGoogleState);
    this.googleInitialPullUnlisten?.();
    this.googleInitialPullUnlisten = null;
    this.calendarSyncActivitySubscriptionGeneration += 1;
    this.calendarSyncActivityUnlisten?.();
    this.calendarSyncActivityUnlisten = null;
    window.removeEventListener('focus', this.refreshWorkspaceOnFocus);
    window.removeEventListener('jin:event-locale-changed', this.refreshTimezoneCopy);
    window.removeEventListener(NOTES_EXPLORER_VIEW_CHANGED, this.refreshNotesLayout);
    this.colorPickers.forEach(picker => picker.destroy());
    this.colorPickers.clear();
    this.databaseHealthRepairDialog?.destroy();
    this.databaseHealthRepairDialog = null;
  }

  changeTextSize(): void {
    this.renderTextSize(this.textSizeRangeTarget.valueAsNumber);
  }

  selectTextSize(): void {
    this.textSizeRangeTarget.value = this.textSizeSelectTarget.value;
    this.textSizeRangeTarget.dispatchEvent(new Event('input', { bubbles: true }));
  }

  resetTextSize(): void {
    this.textSizeRangeTarget.value = '3';
    this.textSizeRangeTarget.dispatchEvent(new Event('input', { bubbles: true }));
  }

  selectNotesLayout(event: Event): void {
    const view = (event.currentTarget as HTMLElement).dataset.notesLayout;
    if (view !== 'list' && view !== 'cards') return;
    saveNotesExplorerView(view);
    this.renderNotesLayout(view);
  }

  private renderNotesLayout(view: NotesExplorerView): void {
    this.notesListTarget.setAttribute('aria-pressed', String(view === 'list'));
    this.notesCardsTarget.setAttribute('aria-pressed', String(view === 'cards'));
  }

  private populateTextSizeSelect(): void {
    this.textSizeSelectTarget.replaceChildren(...DYNAMIC_TYPE_STEPS.map((scale, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = `${textSizeLabel(scale)}${index === 3 ? ' (Default)' : ''}`;
      return option;
    }));
  }

  private refreshAppearanceControls(): void {
    const prefs = loadPrefs();
    initAppearanceControls(this.appearanceElements, prefs);
    this.renderTextSize(textSizeIndex(prefs.textSizeScale));
  }

  private renderTextSize(index: number): void {
    const scale = DYNAMIC_TYPE_STEPS[index] ?? 1;
    const label = textSizeLabel(scale);
    const progress = index / (DYNAMIC_TYPE_STEPS.length - 1);
    this.textSizeRangeTarget.value = String(index);
    this.textSizeRangeTarget.style.setProperty('--settings-range-fill',
      `calc(${10 - 20 * progress}px + ${100 * progress}%)`);
    this.textSizeRangeTarget.setAttribute('aria-valuetext', `${label} body text`);
    this.textSizeSelectTarget.value = String(index);
    this.textSizeValueTarget.textContent = label;
    this.textSizeDefaultTarget.disabled = index === 3;
  }

  async allowNotifications(): Promise<void> {
    if (this.notificationActiveOperations > 0) return;
    await this.runNotificationAction(() => requestNotificationPermission(), true);
  }

  async openNotificationSettings(): Promise<void> {
    if (this.notificationActiveOperations > 0) return;
    await this.runNotificationAction(async () => {
      await openNotificationSettings();
      return notificationStatus();
    }, false, 'Notification Settings opened. Return to Jin and choose Check Again.');
  }

  async sendTestNotification(): Promise<void> {
    if (this.notificationActiveOperations > 0) return;
    const generation = this.beginNotificationOperation();
    this.showNotificationError('');
    try {
      const result = await sendTestNotification();
      if (this.isCurrentNotificationOperation(generation)) {
        this.notificationResultTarget.textContent = result.message;
      }
    } catch (error: unknown) {
      if (this.isCurrentNotificationOperation(generation)) {
        this.showNotificationError(this.notificationErrorMessage(error));
      }
    } finally { this.endNotificationOperation(); }
  }

  async checkNotificationStatus(): Promise<void> {
    if (this.notificationActiveOperations > 0) return;
    await this.loadNotificationStatus();
  }

  private async loadNotificationStatus(): Promise<void> {
    const generation = this.beginNotificationOperation();
    this.showNotificationError('');
    try {
      const status = await notificationStatus();
      if (this.isCurrentNotificationOperation(generation)) {
        this.renderNotificationStatus(status);
      }
    } catch (error: unknown) {
      if (this.isCurrentNotificationOperation(generation)) {
        this.renderNotificationStatusUnavailable();
        this.showNotificationError(this.notificationErrorMessage(error));
      }
    } finally { this.endNotificationOperation(); }
  }

  private async runNotificationAction(
    action: () => Promise<NotificationStatusDto>,
    clearResult: boolean,
    result?: string,
  ): Promise<void> {
    const generation = this.beginNotificationOperation();
    this.showNotificationError('');
    if (clearResult) this.notificationResultTarget.textContent = '';
    try {
      const status = await action();
      if (this.isCurrentNotificationOperation(generation)) {
        this.renderNotificationStatus(status);
        if (result) this.notificationResultTarget.textContent = result;
      }
    } catch (error: unknown) {
      if (this.isCurrentNotificationOperation(generation)) {
        this.showNotificationError(this.notificationErrorMessage(error));
      }
    } finally { this.endNotificationOperation(); }
  }

  private renderNotificationStatus(dto: NotificationStatusDto): void {
    this.lastNotificationStatus = dto;
    this.hasSuccessfulNotificationStatus = true;
    const labels: Record<NotificationStatusDto['permission'], string> = {
      granted: 'Allowed', denied: 'Blocked', prompt: 'Permission needed',
      restricted: 'Restricted', not_applicable: 'Managed by desktop',
      unavailable: 'Unavailable', unknown: 'Unknown',
    };
    this.notificationStatusTarget.textContent = labels[dto.permission];
    this.notificationStatusTarget.dataset.permission = dto.permission;
    this.notificationReasonTarget.textContent = dto.reason;
    this.updateNotificationVisibility();
    this.updateNotificationControls();
  }

  private renderNotificationStatusUnavailable(): void {
    this.lastNotificationStatus = null;
    this.hasSuccessfulNotificationStatus = false;
    this.notificationStatusTarget.textContent = 'Check failed';
    this.notificationStatusTarget.dataset.permission = 'unavailable';
    this.notificationReasonTarget.textContent = 'Notification status is unavailable. Choose Check Again to retry.';
    this.updateNotificationVisibility();
    this.updateNotificationControls();
  }

  private beginNotificationOperation(): number {
    if (this.notificationActiveOperations === 0) {
      const active = document.activeElement;
      const controls = this.notificationControls();
      this.notificationFocusTarget = active instanceof HTMLButtonElement && controls.includes(active)
        ? active
        : null;
    }
    const generation = ++this.notificationOperationGeneration;
    this.notificationActiveOperations += 1;
    this.updateNotificationControls();
    return generation;
  }

  private endNotificationOperation(): void {
    this.notificationActiveOperations = Math.max(0, this.notificationActiveOperations - 1);
    if (this.notificationActiveOperations === 0 && this.notificationRefreshQueued) {
      this.notificationRefreshQueued = false;
      void this.loadNotificationStatus();
      return;
    }
    this.updateNotificationVisibility();
    this.updateNotificationControls();
    this.restoreNotificationFocus();
  }

  private isCurrentNotificationOperation(generation: number): boolean {
    return generation === this.notificationOperationGeneration;
  }

  private requestNotificationRefresh(): void {
    if (this.notificationActiveOperations > 0) {
      this.notificationRefreshQueued = true;
      return;
    }
    void this.loadNotificationStatus();
  }

  private updateNotificationControls(): void {
    const busy = this.notificationActiveOperations > 0;
    this.notificationLoadingTarget.classList.toggle('hidden', !busy);
    const status = this.lastNotificationStatus;
    this.setNotificationControlDisabled(
      this.notificationAllowBtnTarget,
      busy || !this.hasSuccessfulNotificationStatus,
      busy,
    );
    this.setNotificationControlDisabled(
      this.notificationSettingsBtnTarget,
      busy || !this.hasSuccessfulNotificationStatus,
      busy,
    );
    this.setNotificationControlDisabled(this.notificationTestBtnTarget, busy
      || !this.hasSuccessfulNotificationStatus
      || !status
      || !['granted', 'not_applicable'].includes(status.permission), busy);
    this.setNotificationControlDisabled(this.notificationCheckBtnTarget, busy, busy);
  }

  private updateNotificationVisibility(): void {
    const status = this.lastNotificationStatus;
    const allowHidden = !status || !(status.permission === 'prompt' && status.can_request);
    const settingsHidden = !status || !status.can_open_settings;
    const preserveBusyFocus = this.notificationActiveOperations > 0;
    this.notificationAllowBtnTarget.hidden = allowHidden
      && !(preserveBusyFocus && this.notificationFocusTarget === this.notificationAllowBtnTarget);
    this.notificationSettingsBtnTarget.hidden = settingsHidden
      && !(preserveBusyFocus && this.notificationFocusTarget === this.notificationSettingsBtnTarget);
  }

  private notificationControls(): HTMLButtonElement[] {
    return [
      this.notificationAllowBtnTarget,
      this.notificationSettingsBtnTarget,
      this.notificationTestBtnTarget,
      this.notificationCheckBtnTarget,
    ];
  }

  private setNotificationControlDisabled(
    control: HTMLButtonElement,
    disabled: boolean,
    busy: boolean,
  ): void {
    const preserveFocusedControl = busy && control === this.notificationFocusTarget;
    control.disabled = disabled && !preserveFocusedControl;
    if (preserveFocusedControl) control.setAttribute('aria-disabled', 'true');
    else control.removeAttribute('aria-disabled');
  }

  private restoreNotificationFocus(): void {
    const target = this.notificationFocusTarget;
    this.notificationFocusTarget = null;
    if (!target?.isConnected) return;
    if (!target.hidden && !target.disabled) {
      target.focus({ preventScroll: true });
      return;
    }
    if (!this.notificationCheckBtnTarget.hidden && !this.notificationCheckBtnTarget.disabled) {
      this.notificationCheckBtnTarget.focus({ preventScroll: true });
    }
  }

  private showNotificationError(message: string): void {
    this.notificationErrorTarget.textContent = message;
    this.notificationErrorTarget.classList.toggle('hidden', !message);
  }

  private notificationErrorMessage(error: unknown): string {
    if (isJinErrorDto(error)) return error.message;
    if (typeof error === 'string') return error;
    return 'Could not update notification settings.';
  }

  async addGoogleAccount(): Promise<void> {
    if (!this.hasGoogleAccountAliasInputTarget) return;
    const alias = this.googleAccountAliasInputTarget.value.trim();
    if (!alias) return this.showGoogleAccountsError('Enter an account alias.');
    try {
      await addGoogleAccount(alias);
      this.googleAccountAliasInputTarget.value = '';
      await this.loadGoogleAccounts();
    } catch (error: unknown) {
      this.showGoogleAccountsError(isJinErrorDto(error) ? error.message : toSyntheticErrorDto(error, 'Could not add account.').message);
    }
  }

  async connectNewGoogleAccount(): Promise<void> {
    if (this.googleConnectionBusy || this.googleConnectionCancelling) return;
    const alias = this.hasGoogleAccountAliasInputTarget ? this.googleAccountAliasInputTarget.value.trim() : '';
    await this.beginGoogleConnection(alias || undefined, null);
  }

  async selectGoogleComfortMode(): Promise<void> {
    await this.changeGoogleOAuthMode('comfort');
  }

  async selectGoogleSovereignMode(): Promise<void> {
    await this.changeGoogleOAuthMode('sovereign');
  }

  private async changeGoogleOAuthMode(mode: 'comfort' | 'sovereign'): Promise<void> {
    if (this.googleConnectionBusy || this.googleOAuthModeChanging || this.googleConnectionCancelling || this.googleOAuthMode?.mode_locked_by_environment) return;
    if (this.googleOAuthMode?.mode === mode) return;
    this.googleOAuthModeChanging = true;
    this.setGoogleConnectionBusy(this.googleConnectionBusy);
    try {
      await setGoogleOAuthMode(mode);
      await this.loadGoogleAccounts();
      this.showGoogleAccountsStatus(mode === 'comfort'
        ? 'Comfort mode selected. Reconnect any existing Google accounts to use Jin Connect.'
        : 'Full sovereign mode selected. Reconnect any existing Google accounts after importing your client.');
    } catch (error: unknown) {
      this.showGoogleAccountsError(isJinErrorDto(error) ? error.message : toSyntheticErrorDto(error, 'Could not change Google connection mode.').message);
    } finally {
      this.googleOAuthModeChanging = false;
      this.setGoogleConnectionBusy(this.googleConnectionBusy);
    }
  }

  private async beginGoogleConnection(
    alias: string | undefined,
    accountId: string | null,
    clientWasJustImported = false,
  ): Promise<void> {
    if (this.googleConnectionBusy || this.googleOAuthModeChanging || this.googleConnectionCancelling) return;
    const generation = ++this.googleConnectionGeneration;
    const attemptId = crypto.randomUUID();
    this.googleConnectionBusy = true;
    this.googleConnectionAttemptId = attemptId;
    this.googleConnectionBrowserStarted = false;
    this.pendingGoogleReconnectId = accountId;
    this.googleInitialPullAttemptId = attemptId;
    this.googleInitialPullResult = null;
    this.googleConnectionCheckingCredentials = !clientWasJustImported;
    this.setGoogleConnectionBusy(true);
    this.showGoogleAccountsError('');
    this.showGoogleAccountsStatus('');
    try {
      const mode = this.googleOAuthMode ?? await googleOAuthModeStatus();
      this.setGoogleOAuthModeState(mode);
      const configured = clientWasJustImported || await googleClientConfigured();
      if (!this.isCurrentGoogleConnection(generation, attemptId)) return;
      this.googleConnectionCheckingCredentials = false;
      this.setGoogleClientConfiguredState(configured);
      if (!configured) {
        if (mode.mode_locked_by_environment) {
          this.showGoogleAccountsError(mode.owner_complete
            ? 'Google credentials are controlled by this launch environment. Connect with the configured account, or restart without those environment values to choose a mode.'
            : 'Google environment credentials are incomplete. Set both JIN_GOOGLE_CLIENT_ID and JIN_GOOGLE_CLIENT_SECRET, or restart without them before choosing a connection mode.');
          return;
        }
        if (mode.mode !== 'sovereign') {
          this.googleConnectionBusy = false;
          this.googleConnectionAttemptId = null;
          this.googleInitialPullAttemptId = null;
          this.setGoogleConnectionBusy(false);
          this.showGoogleAccountsError('Jin Connect is not available in this build. Select Full sovereign mode to use your own Google OAuth client.');
          return;
        }
        if (this.hasGoogleSetupDetailsTarget) {
          this.googleSetupDetailsTarget.open = true;
        }
        this.googleConnectionBusy = false;
        this.googleConnectionAttemptId = null;
        this.googleInitialPullAttemptId = null;
        this.setGoogleConnectionBusy(false);
        await this.chooseGoogleClientJson(alias, accountId);
        return;
      }
      this.setGoogleConnectionBusy(true);
      this.showGoogleAccountsStatus('Complete Google sign-in in your system browser. Jin will finish connecting when you return.');
      this.googleConnectionBrowserStarted = true;
      const accounts = accountId
        ? await connectGoogleAccount(accountId, attemptId)
        : await connectNewGoogleAccount(alias, attemptId);
      if (!this.isCurrentGoogleConnection(generation, attemptId)) return;
      this.renderGoogleAccounts(accounts);
      if (this.hasGoogleAccountAliasInputTarget) this.googleAccountAliasInputTarget.value = '';
      if (this.hasGoogleSetupDetailsTarget) this.googleSetupDetailsTarget.hidden = true;
      this.renderGoogleInitialPullStatus();
      this.pendingGoogleReconnectId = null;
    } catch (error: unknown) {
      if (!this.isCurrentGoogleConnection(generation, attemptId)) return;
      this.pendingGoogleReconnectId = null;
      await this.loadGoogleAccounts(true);
      if (!this.isCurrentGoogleConnection(generation, attemptId)) return;
      this.showGoogleAccountsStatus('');
      this.showGoogleAccountsError(isJinErrorDto(error) ? error.message : toSyntheticErrorDto(error, 'Could not connect Google Calendar.').message);
    } finally {
      if (!this.isCurrentGoogleConnection(generation, attemptId)) return;
      this.googleConnectionBusy = false;
      this.googleConnectionCheckingCredentials = false;
      this.googleConnectionAttemptId = null;
      this.googleConnectionBrowserStarted = false;
      this.setGoogleConnectionBusy(false);
    }
  }

  async cancelGoogleConnection(): Promise<void> {
    const attemptId = this.googleConnectionAttemptId;
    if (!attemptId || !this.googleConnectionBusy) return;

    if (!this.googleConnectionBrowserStarted) {
      this.finishGoogleConnectionCancellation();
      return;
    }

    this.googleConnectionCancelling = true;
    this.showGoogleAccountsError('');
    this.setGoogleConnectionBusy(true);

    try {
      const cancelled = await cancelGoogleConnection(attemptId);
      if (cancelled) {
        this.finishGoogleConnectionCancellation();
        await this.loadGoogleAccounts();
        return;
      }
      // The attempt may have timed out, committed, or be completing discovery.
      // Its original promise remains authoritative in every one of those cases.
      return;
    } catch (error: unknown) {
      this.showGoogleAccountsError(isJinErrorDto(error)
        ? error.message
        : toSyntheticErrorDto(error, 'Could not cancel Google sign-in. The browser sign-in is still active.').message);
    } finally {
      this.googleConnectionCancelling = false;
      this.setGoogleConnectionBusy(this.googleConnectionBusy);
    }
  }

  private finishGoogleConnectionCancellation(): void {
    ++this.googleConnectionGeneration;
    this.googleConnectionBusy = false;
    this.googleConnectionCheckingCredentials = false;
    this.googleClientImporting = false;
    this.googleConnectionAttemptId = null;
    this.googleConnectionBrowserStarted = false;
    this.pendingGoogleReconnectId = null;
    this.googleInitialPullAttemptId = null;
    this.googleInitialPullResult = null;
    this.setGoogleConnectionBusy(false);
    this.showGoogleAccountsError('');
    this.showGoogleAccountsStatus('Google sign-in cancelled. You can connect an account whenever you are ready.');
  }

  private isCurrentGoogleConnection(generation: number, attemptId: string): boolean {
    return this.googleConnectionGeneration === generation && this.googleConnectionAttemptId === attemptId;
  }

  async importGoogleClientJson(): Promise<void> {
    await this.chooseGoogleClientJson(
      this.hasGoogleAccountAliasInputTarget ? this.googleAccountAliasInputTarget.value.trim() || undefined : undefined,
      this.pendingGoogleReconnectId,
    );
  }

  private async chooseGoogleClientJson(alias: string | undefined, accountId: string | null): Promise<void> {
    if (this.googleConnectionBusy || this.googleConnectionCancelling) return;
    this.googleConnectionBusy = true;
    this.googleClientImporting = true;
    this.pendingGoogleReconnectId = accountId;
    this.setGoogleConnectionBusy(true);
    this.showGoogleAccountsError('');
    this.showGoogleAccountsStatus('');
    let handingOffToGoogleConnection = false;
    try {
      const imported = await importGoogleClientJson();
      if (imported) {
        this.setGoogleClientConfiguredState(true);
        if (this.hasGoogleSetupDetailsTarget) this.googleSetupDetailsTarget.open = false;
        this.googleConnectionBusy = false;
        this.googleClientImporting = false;
        this.setGoogleConnectionBusy(false);
        handingOffToGoogleConnection = true;
        await this.beginGoogleConnection(alias, accountId, true);
      } else {
        ++this.googleConnectionGeneration;
        this.showGoogleAccountsStatus('Google OAuth client import was cancelled. Your account was not changed.');
      }
    } catch (error: unknown) {
      ++this.googleConnectionGeneration;
      this.showGoogleAccountsStatus('');
      this.showGoogleAccountsError(isJinErrorDto(error) ? error.message : toSyntheticErrorDto(error, 'Could not import the Google OAuth client JSON.').message);
    } finally {
      if (!handingOffToGoogleConnection) {
        this.googleConnectionBusy = false;
        this.googleClientImporting = false;
        this.setGoogleConnectionBusy(false);
      }
    }
  }

  private setGoogleConnectionBusy(busy: boolean): void {
    const controlsBusy = busy || this.googleOAuthModeChanging;
    const modeControlsDisabled = controlsBusy || this.googleConnectionCancelling || this.googleOAuthMode?.mode_locked_by_environment === true;
    if (this.hasGoogleComfortModeBtnTarget) this.googleComfortModeBtnTarget.disabled = modeControlsDisabled;
    if (this.hasGoogleSovereignModeBtnTarget) this.googleSovereignModeBtnTarget.disabled = modeControlsDisabled;
    if (this.hasConnectGoogleCalendarBtnTarget) {
      const comfortUnavailable = this.googleOAuthMode?.mode === 'comfort' && !this.googleOAuthMode.publisher_available;
      this.connectGoogleCalendarBtnTarget.disabled = controlsBusy || this.googleConnectionCancelling || comfortUnavailable;
      this.connectGoogleCalendarBtnTarget.textContent = this.googleConnectionCancelling
        ? 'Cancelling Google sign-in…'
        : this.googleOAuthModeChanging
          ? 'Changing Google connection mode…'
          : this.googleClientImporting || (!busy && this.googleOAuthMode?.mode === 'sovereign' && this.googleClientConfiguredState === false)
          ? 'Choose Google client JSON…'
          : this.googleConnectionCheckingCredentials
            ? 'Checking Google setup…'
            : busy
              ? 'Opening Google sign-in…'
              : this.googleOAuthMode?.mode === 'comfort'
                ? comfortUnavailable ? 'Jin Connect unavailable' : 'Connect with Jin'
                : 'Connect Google Calendar';
    }
    if (this.hasCancelGoogleConnectionBtnTarget) {
      const canCancel = busy && this.googleConnectionAttemptId !== null && !this.googleClientImporting;
      this.cancelGoogleConnectionBtnTarget.hidden = !canCancel;
      this.cancelGoogleConnectionBtnTarget.classList.toggle('hidden', !canCancel);
      this.cancelGoogleConnectionBtnTarget.disabled = this.googleConnectionCancelling;
    }
    if (this.hasGoogleAccountsListTarget) {
      const disabled = controlsBusy || this.googleConnectionCancelling;
      this.googleAccountsListTarget
        .querySelectorAll<HTMLButtonElement>('button[data-google-account-connect]')
        .forEach(button => { button.disabled = disabled; });
    }
  }

  async openGoogleCalendarApi(): Promise<void> {
    await this.openGoogleSetupUrl('https://console.cloud.google.com/apis/library/calendar-json.googleapis.com');
  }

  async openGoogleOAuthClients(): Promise<void> {
    await this.openGoogleSetupUrl('https://console.cloud.google.com/apis/credentials');
  }

  private async openGoogleSetupUrl(url: string): Promise<void> {
    try {
      await openExternalUrl(url);
    } catch (error: unknown) {
      this.showGoogleAccountsError(isJinErrorDto(error)
        ? error.message
        : 'Could not open Google Cloud. Open it in your browser and continue setup.');
    }
  }

  private async loadGoogleAccounts(allowDuringConnection = false): Promise<void> {
    const refreshGeneration = this.googleConnectionGeneration;
    try {
      const [accounts, mode, configured] = await Promise.all([
        listGoogleAccounts(), googleOAuthModeStatus(), googleClientConfigured(),
      ]);
      if ((!allowDuringConnection && (this.googleConnectionBusy || this.googleConnectionCancelling))
        || refreshGeneration !== this.googleConnectionGeneration) return;
      this.renderGoogleAccounts(accounts);
      this.showGoogleAccountsError('');
      this.setGoogleOAuthModeState(mode);
      this.setGoogleClientConfiguredState(configured);
    } catch (error: unknown) {
      if ((!allowDuringConnection && (this.googleConnectionBusy || this.googleConnectionCancelling))
        || refreshGeneration !== this.googleConnectionGeneration) return;
      this.showGoogleAccountsError(isJinErrorDto(error) ? error.message : toSyntheticErrorDto(error, 'Could not load accounts.').message);
    }
  }

  private setGoogleClientConfiguredState(configured: boolean): void {
    this.googleClientConfiguredState = configured;
    const sovereign = this.googleOAuthMode?.mode === 'sovereign';
    if (this.hasGoogleSetupDetailsTarget) this.googleSetupDetailsTarget.hidden = !sovereign;
    if (this.hasGoogleClientSetupHintTarget) {
      this.googleClientSetupHintTarget.hidden = !sovereign || configured;
      this.googleClientSetupHintTarget.classList.toggle('hidden', !sovereign || configured);
    }
    this.setGoogleConnectionBusy(this.googleConnectionBusy);
  }

  private setGoogleOAuthModeState(mode: GoogleOAuthModeStatusDto): void {
    this.googleOAuthMode = mode;
    if (this.hasGoogleComfortModeBtnTarget) {
      this.googleComfortModeBtnTarget.setAttribute('aria-pressed', String(mode.mode === 'comfort'));
      this.googleComfortModeBtnTarget.disabled = mode.mode_locked_by_environment || this.googleConnectionBusy || this.googleConnectionCancelling;
    }
    if (this.hasGoogleSovereignModeBtnTarget) {
      this.googleSovereignModeBtnTarget.setAttribute('aria-pressed', String(mode.mode === 'sovereign'));
      this.googleSovereignModeBtnTarget.disabled = mode.mode_locked_by_environment || this.googleConnectionBusy || this.googleConnectionCancelling;
    }
    if (this.hasGoogleOAuthModeDescriptionTarget) {
      this.googleOAuthModeDescriptionTarget.textContent = mode.mode_locked_by_environment
        ? mode.owner_complete
          ? 'This launch uses Google credentials supplied by its environment.'
          : 'This launch has incomplete Google environment credentials. Set both values or remove them before choosing a connection mode.'
        : mode.mode === 'comfort'
          ? mode.publisher_available
            ? 'Connect with Jin’s Google app in your browser.'
            : 'Jin Connect is unavailable in this private build. Choose Full sovereign to use your own Google OAuth app.'
          : 'Use your own Google Cloud Desktop OAuth app. Your client stays on this device.';
    }
  }

  private showGoogleAccountsError(message: string): void {
    if (!this.hasGoogleAccountsErrorTarget) return;
    this.googleAccountsErrorTarget.textContent = message;
    this.googleAccountsErrorTarget.classList.toggle('hidden', !message);
  }

  private showGoogleAccountsStatus(message: string): void {
    if (!this.hasGoogleAccountsStatusTarget) return;
    this.googleAccountsStatusTarget.textContent = message;
    this.googleAccountsStatusTarget.classList.toggle('hidden', !message);
  }

  private renderGoogleInitialPullStatus(): void {
    const result = this.googleInitialPullResult;
    const retry = result === 'partial' || result === 'error';
    if (this.hasGoogleInitialSyncRetryBtnTarget) {
      this.googleInitialSyncRetryBtnTarget.hidden = !retry;
      this.googleInitialSyncRetryBtnTarget.classList.toggle('hidden', !retry);
    }
    if (result === 'ok') {
      this.showGoogleAccountsStatus('Google Calendar is ready. Imported events are now available in Calendar.');
    } else if (result === 'partial') {
      this.showGoogleAccountsStatus('Google Calendar connected. Some events could not be imported. Use Sync Now to retry.');
    } else if (result === 'error') {
      this.showGoogleAccountsStatus('Google Calendar connected. The initial import could not finish. Use Sync Now to retry.');
    } else {
      this.showGoogleAccountsStatus('Google Calendar connected. Importing events…');
    }
  }

  private async subscribeToGoogleInitialPulls(): Promise<void> {
    const generation = this.googleInitialPullSubscriptionGeneration;
    let unlisten: UnlistenFn | null = null;
    try {
      unlisten = await listen<GoogleInitialPullFinished>(
        'jin:google-calendar-initial-pull-finished',
        ({ payload }) => this.handleGoogleInitialPullFinished(payload),
      );
    } catch (error: unknown) {
      // Web and older native bridges can still provide the snapshot command.
    }
    if (generation !== this.googleInitialPullSubscriptionGeneration) {
      unlisten?.();
      return;
    }
    this.googleInitialPullUnlisten = unlisten;
  }

  /** Listen before reading the snapshot so a route opened mid-refresh catches up without a race. */
  private async subscribeToCalendarSyncActivity(): Promise<void> {
    const generation = ++this.calendarSyncActivitySubscriptionGeneration;
    let unlisten: UnlistenFn | null = null;
    try {
      unlisten = await listen<CalendarSyncActivityDto>('jin:calendar-sync-activity', ({ payload }) => {
        this.applyCalendarSyncActivity(payload);
      });
    } catch {
      // Older bridges and the browser fixture still expose the snapshot command.
    }
    if (generation !== this.calendarSyncActivitySubscriptionGeneration) {
      unlisten?.();
      return;
    }
    this.calendarSyncActivityUnlisten = unlisten;
    try {
      this.applyCalendarSyncActivity(await calendarSyncActivity());
    } catch {
      // The deterministic web fixture has no native snapshot command.
    }
  }

  private applyCalendarSyncActivity(activity: CalendarSyncActivityDto): void {
    if (!activity || typeof activity.running !== 'boolean' || !Number.isFinite(activity.revision)
      || ![null, 'inbound', 'manual', 'discovery'].includes(activity.kind)) return;
    if (activity.revision < this.calendarSyncActivity.revision) return;
    const changed = activity.revision !== this.calendarSyncActivity.revision
      || activity.running !== this.calendarSyncActivity.running;
    this.calendarSyncActivity = activity;
    if (!changed) return;
    this.renderCalendarSyncActivity();
  }

  private renderCalendarSyncActivity(): void {
    const busy = this.calendarSyncActivity?.running === true;
    this.element.setAttribute('aria-busy', String(busy));
    if (busy && this.hasGoogleAccountsStatusTarget) {
      const icon = document.createElement('i');
      icon.dataset.lucide = 'loader';
      icon.setAttribute('aria-hidden', 'true');
      const copy = document.createElement('span');
      copy.textContent = eventMessage('calendarUpdating', resolveEventLocale());
      this.googleAccountsStatusTarget.replaceChildren(icon, copy);
      this.googleAccountsStatusTarget.classList.remove('hidden');
      this.googleAccountsStatusTarget.classList.add('calendar-sync-status');
      this.googleAccountsStatusTarget.setAttribute('aria-busy', 'true');
      initIcons();
    } else if (this.googleInitialPullResult === null) {
      this.showGoogleAccountsStatus('');
    }
    if (!busy && this.hasGoogleAccountsStatusTarget) {
      this.googleAccountsStatusTarget.classList.remove('calendar-sync-status');
      this.googleAccountsStatusTarget.removeAttribute('aria-busy');
    }
    this.element.querySelectorAll<HTMLButtonElement>('[data-calendar-refresh="true"]').forEach(button => {
      button.disabled = busy || button.dataset.calendarRefreshEnabled !== 'true';
    });
    this.renderCalendarSyncButton(busy);
  }

  /** Keep the bottom Sync action truthful when the account list is out of view. */
  private renderCalendarSyncButton(busy: boolean): void {
    if (!this.hasSyncBtnTarget) return;
    const button = this.syncBtnTarget;
    if (busy) {
      if (button.dataset.calendarSyncIdleMarkup === undefined) {
        button.dataset.calendarSyncIdleMarkup = button.innerHTML;
      }
      const icon = document.createElement('i');
      icon.dataset.lucide = 'loader';
      icon.setAttribute('aria-hidden', 'true');
      const copy = document.createElement('span');
      copy.textContent = eventMessage('calendarUpdating', resolveEventLocale());
      button.replaceChildren(icon, copy);
      button.classList.add('calendar-sync-button');
      button.disabled = true;
      initIcons();
      return;
    }
    if (button.dataset.calendarSyncIdleMarkup !== undefined) {
      button.innerHTML = button.dataset.calendarSyncIdleMarkup;
      delete button.dataset.calendarSyncIdleMarkup;
    }
    button.classList.remove('calendar-sync-button');
    button.disabled = false;
  }

  private handleGoogleInitialPullFinished(result: GoogleInitialPullFinished): void {
    if (!result || typeof result.attempt_id !== 'string' || typeof result.account_id !== 'string'
      || !['ok', 'partial', 'error'].includes(result.status)) return;
    if (result.attempt_id !== this.googleInitialPullAttemptId) return;
    this.googleInitialPullResult = result.status;
    this.renderGoogleInitialPullStatus();
  }

  private renderGoogleAccounts(accounts: GoogleAccountDto[]): void {
    window.dispatchEvent(new CustomEvent('jin:google-accounts-loaded', { detail: accounts }));
    if (!this.hasGoogleAccountsListTarget) return;
    const list = this.googleAccountsListTarget;
    for (const [key, picker] of this.colorPickers) {
      if (key.startsWith('google:')) { picker.destroy(); this.colorPickers.delete(key); }
    }
    list.replaceChildren();
    if (accounts.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'color-secondary text-callout';
      empty.textContent = 'No Google accounts configured.';
      list.appendChild(empty);
      return;
    }
    for (const account of accounts) {
      const card = document.createElement('article');
      card.className = 'google-account-card';
      card.setAttribute('aria-label', `${account.alias} Google account`);

      const heading = document.createElement('div');
      heading.className = 'google-account-card__heading';
      const alias = document.createElement('input');
      alias.className = 'settings-input';
      alias.value = account.alias;
      alias.setAttribute('aria-label', `Alias for ${account.alias}`);
      alias.addEventListener('change', () => void this.updateGoogleAlias(account.id, alias.value));
      heading.appendChild(alias);
      const state = document.createElement('span');
      state.className = 'auth-status-pill jin-badge';
      state.textContent = account.state === 'needs_reauth' ? 'Reconnect on this device' : account.state.replace('_', ' ');
      state.dataset.state = account.state;
      heading.appendChild(state);
      card.appendChild(heading);

      const principal = document.createElement('p');
      principal.className = 'color-secondary text-footnote';
      principal.textContent = account.principal ?? 'Authentication pending';
      card.appendChild(principal);

      if (account.state === 'needs_reauth') {
        const recovery = document.createElement('p');
        recovery.className = 'text-callout';
        recovery.textContent = 'Calendar sync is paused on this device. Reconnect this account here, then review any changes awaiting approval below.';
        card.appendChild(recovery);
      }

      const calendars = document.createElement('div');
      calendars.className = 'google-calendar-list';
      for (const calendar of account.calendars) {
        const row = document.createElement('div');
        row.className = 'settings-row settings-calendar-row';
        const toggleControl = createJinCheckbox(
          `${calendar.name} · ${calendar.access_role}${calendar.available ? '' : ' · unavailable'}`,
          'settings-calendar-row__toggle',
        );
        const { element: toggleLabel, input: toggle } = toggleControl;
        toggle.checked = calendar.enabled;
        toggle.disabled = !calendar.available;
        toggle.setAttribute('aria-label', `Sync ${calendar.name}`);
        toggle.addEventListener('change', () => void this.toggleGoogleCalendar(account.id, calendar.calendar_id, toggle.checked));
        const key = googleCalendarKey(account.id, calendar.calendar_id);
        const picker = createJinColorPicker({
          value: calendarColor(key, loadCalendarColors()),
          label: `Color for ${account.alias} ${calendar.name}`,
          onPick: color => this.updateCalendarColor(key, color),
        });
        this.colorPickers.set(key, picker);
        row.append(toggleLabel, picker.element);
        calendars.appendChild(row);
      }
      card.appendChild(calendars);

      const actions = document.createElement('div');
      actions.className = 'settings-section__actions';
      const refresh = document.createElement('button');
      refresh.type = 'button';
      refresh.className = 'btn-secondary tap-target';
      refresh.textContent = 'Refresh calendars';
      refresh.dataset.calendarRefresh = 'true';
      refresh.dataset.calendarRefreshEnabled = String(account.state === 'connected');
      refresh.disabled = account.state !== 'connected' || this.calendarSyncActivity?.running === true;
      refresh.addEventListener('click', () => void this.refreshGoogleAccount(account.id));
      const connect = document.createElement('button');
      connect.type = 'button';
      connect.className = 'btn-primary tap-target';
      connect.textContent = account.state === 'pending'
        ? 'Retry'
        : account.state === 'needs_reauth'
          ? 'Reconnect on this device'
          : account.state === 'connected'
            ? 'Reconnect'
          : 'Connect';
      connect.dataset.googleAccountConnect = account.id;
      connect.disabled = this.googleConnectionBusy || this.googleConnectionCancelling;
      connect.addEventListener('click', () => void this.connectGoogleAccount(account.id));
      const disconnect = document.createElement('button');
      disconnect.type = 'button';
      disconnect.className = 'btn-secondary tap-target';
      disconnect.textContent = 'Disconnect';
      disconnect.disabled = account.state === 'disconnected';
      disconnect.addEventListener('click', () => void this.disconnectGoogleAccount(account.id));
      actions.append(connect, refresh, disconnect);
      card.appendChild(actions);
      list.appendChild(card);
    }
  }

  private renderJinCalendarColorPicker(): void {
    if (!this.hasJinCalendarColorPickerTarget) return;
    this.colorPickers.get(JIN_CALENDAR_KEY)?.destroy();
    const picker = createJinColorPicker({
      value: calendarColor(JIN_CALENDAR_KEY, loadCalendarColors()),
      label: 'Color for Jin calendar',
      onPick: color => this.updateCalendarColor(JIN_CALENDAR_KEY, color),
    });
    this.colorPickers.set(JIN_CALENDAR_KEY, picker);
    this.jinCalendarColorPickerTarget.replaceChildren(picker.element);
  }

  private updateCalendarColor(key: string, color: Parameters<typeof saveCalendarColor>[1]): void {
    saveCalendarColor(key, color);
    window.dispatchEvent(new CustomEvent('jin:calendar-colors-changed'));
  }

  private async updateGoogleAlias(accountId: string, alias: string): Promise<void> {
    try { this.renderGoogleAccounts(await renameGoogleAccount(accountId, alias)); }
    catch (error: unknown) { this.showGoogleAccountsError(isJinErrorDto(error) ? error.message : toSyntheticErrorDto(error, 'Could not rename account.').message); }
  }

  private async refreshGoogleAccount(accountId: string): Promise<void> {
    if (this.calendarSyncActivity?.running === true) {
      this.showGoogleAccountsStatus(eventMessage('calendarUpdateAlreadyInProgress', resolveEventLocale()));
      return;
    }
    try { this.renderGoogleAccounts(await refreshGoogleCalendars(accountId)); }
    catch (error: unknown) {
      await this.loadGoogleAccounts();
      const message = this.calendarSyncMessage(error);
      if (isCalendarSyncBusyError(error)) this.showGoogleAccountsStatus(message);
      else this.showGoogleAccountsError(message);
    }
  }

  private async connectGoogleAccount(accountId: string): Promise<void> {
    if (this.googleConnectionBusy || this.googleConnectionCancelling) return;
    await this.beginGoogleConnection(undefined, accountId);
  }

  private async toggleGoogleCalendar(accountId: string, calendarId: string, enabled: boolean): Promise<void> {
    try { this.renderGoogleAccounts(await setGoogleCalendarEnabled(accountId, calendarId, enabled)); }
    catch (error: unknown) { this.showGoogleAccountsError(isJinErrorDto(error) ? error.message : toSyntheticErrorDto(error, 'Could not update calendar.').message); }
  }

  private async disconnectGoogleAccount(accountId: string): Promise<void> {
    try {
      this.renderGoogleAccounts(await disconnectGoogleAccount(accountId));
      await this.loadQuarantinedOperations();
    }
    catch (error: unknown) { this.showGoogleAccountsError(isJinErrorDto(error) ? error.message : toSyntheticErrorDto(error, 'Could not disconnect account.').message); }
  }

  private async loadQuarantinedOperations(): Promise<void> {
    if (!this.hasQuarantinedOperationsListTarget) return;
    try {
      this.renderQuarantinedOperations(await listQuarantinedSyncOperations());
      this.showQuarantinedOperationsError('');
    } catch (error: unknown) {
      this.showQuarantinedOperationsError(isJinErrorDto(error) ? error.message : toSyntheticErrorDto(error, 'Could not load changes awaiting review.').message);
    }
  }

  private renderQuarantinedOperations(operations: QuarantinedSyncOperationDto[]): void {
    if (!this.hasQuarantinedOperationsListTarget) return;
    const list = this.quarantinedOperationsListTarget;
    list.replaceChildren();
    if (operations.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'color-secondary text-callout';
      empty.textContent = 'No changes are awaiting review.';
      list.appendChild(empty);
      return;
    }
    for (const operation of operations) {
      const card = document.createElement('article');
      card.className = 'quarantined-operation-card';
      card.setAttribute('aria-label', `${operation.event_title ?? 'Calendar event'} awaiting review`);
      const title = document.createElement('strong');
      title.textContent = operation.event_title ?? 'Calendar event';
      const route = document.createElement('p');
      route.className = 'color-secondary text-footnote';
      route.textContent = `${operation.account_alias} · ${operation.calendar_name}`;
      const reason = document.createElement('p');
      reason.className = 'text-callout';
      reason.textContent = formatCalendarPauseReason(operation.pause_reason);
      const actionLabel = document.createElement('p');
      actionLabel.className = 'color-secondary text-footnote';
      const action = { insert: 'Create event', patch: 'Update event', delete: 'Delete event' }[operation.operation] ?? 'Sync event';
      actionLabel.textContent = `${action} on this Google calendar.`;
      const actions = document.createElement('div');
      actions.className = 'settings-section__actions';
      const resume = document.createElement('button');
      resume.type = 'button'; resume.className = 'btn-primary tap-target'; resume.textContent = 'Retry sync';
      resume.addEventListener('click', () => { resume.disabled = true; cancel.disabled = true; resume.textContent = 'Syncing…'; void this.reviewQuarantinedOperation(operation, true); });
      const cancel = document.createElement('button');
      cancel.type = 'button'; cancel.className = 'btn-secondary tap-target'; cancel.textContent = 'Cancel change';
      cancel.addEventListener('click', () => void this.reviewQuarantinedOperation(operation, false));
      actions.append(resume, cancel);
      card.append(title, route, reason, actionLabel, actions);
      list.appendChild(card);
    }
  }

  private async reviewQuarantinedOperation(operation: QuarantinedSyncOperationDto, resume: boolean): Promise<void> {
    try {
      await reviewQuarantinedSyncOperation(operation, resume);
      if (resume) await syncCalendarEvent(operation.jin_id);
      await this.loadQuarantinedOperations();
      this.showQuarantinedOperationsError('');
      this.dispatch('events-mutated', { prefix: 'jin', bubbles: true });
      if (resume) this.dispatch('navigate', { prefix: 'jin', bubbles: true, detail: { kind: 'events', id: operation.jin_id } });
    } catch (error: unknown) {
      await this.loadQuarantinedOperations();
      this.showQuarantinedOperationsError(isJinErrorDto(error) ? error.message : toSyntheticErrorDto(error, 'Could not review this change.').message);
    } finally {
      window.dispatchEvent(new CustomEvent('jin:google-state-changed'));
    }
  }

  private showQuarantinedOperationsError(message: string): void {
    if (!this.hasQuarantinedOperationsErrorTarget) return;
    this.quarantinedOperationsErrorTarget.textContent = message;
    this.quarantinedOperationsErrorTarget.classList.toggle('hidden', !message);
  }

  changeEventLocale(): void {
    if (!this.hasEventLocaleSelectTarget) return;
    saveEventLocalePreference(this.eventLocaleSelectTarget.value);
    this.renderEventLocaleSelect();
  }

  private renderEventLocaleSelect(): void {
    if (!this.hasEventLocaleSelectTarget) return;
    const selected = loadEventLocalePreference();
    this.eventLocaleSelectTarget.innerHTML = '';
    for (const option of eventLocaleOptions(resolveEventLocale(selected))) {
      const element = document.createElement('option');
      element.value = option.value;
      element.textContent = option.label;
      element.selected = option.value === selected;
      this.eventLocaleSelectTarget.appendChild(element);
    }
  }

  // ── Sync action ───────────────────────────────────────────────────────────

  /**
   * runSync — triggers run_sync().
   *
   * On success: renders pulled/pushed/conflicts/resolved + status.
   * On code:5 (auth): shows "Connect Google first" message.
   * On code:6 (offline): shows "queued" message; does not block.
   */
  async runSync(): Promise<void> {
    if (this.calendarSyncActivity?.running === true) {
      this.showGoogleAccountsStatus(eventMessage('calendarUpdateAlreadyInProgress', resolveEventLocale()));
      return;
    }
    const el = this.syncElements;
    const retryingInitialImport = this.googleInitialPullResult === 'partial' || this.googleInitialPullResult === 'error';
    if (retryingInitialImport && this.hasGoogleInitialSyncRetryBtnTarget) {
      this.googleInitialSyncRetryBtnTarget.disabled = true;
    }
    renderSyncLoading(el);

    try {
      const dto = await runSync();
      const result = formatSyncResult(dto);
      result.errors = [...new Set((dto.errors ?? []).map(error => this.calendarSyncMessage(error)))];
      const contention = eventMessage('calendarUpdateAlreadyInProgress', resolveEventLocale());
      if (result.errors.length > 0 && result.errors.every(error => error === contention)) {
        // Another real refresh owns the lock. This is useful state, not an error.
        renderSyncIdle(el);
        this.showGoogleAccountsStatus(contention);
      } else {
        renderSyncResult(el, result);
      }
      this.dispatch('events-mutated', { prefix: 'jin', bubbles: true });
      if (retryingInitialImport && dto.status === 'ok') this.clearGoogleInitialPullStatus();
    } catch (err: unknown) {
      if (isCalendarSyncBusyError(err)) {
        renderSyncIdle(el);
        this.showGoogleAccountsStatus(this.calendarSyncMessage(err));
      } else if (isJinErrorDto(err)) {
        renderSyncError(el, formatSyncError(err));
      } else {
        renderSyncError(el, toSyntheticErrorDto(err, 'Calendar sync').message);
      }
    } finally {
      if (retryingInitialImport && this.hasGoogleInitialSyncRetryBtnTarget) {
        this.googleInitialSyncRetryBtnTarget.disabled = false;
      }
      await this.loadGoogleAccounts();
      if (this.hasQuarantinedOperationsListTarget) await this.loadQuarantinedOperations();
      window.dispatchEvent(new CustomEvent('jin:google-state-changed'));
    }
  }

  private clearGoogleInitialPullStatus(): void {
    this.googleInitialPullAttemptId = null;
    this.googleInitialPullResult = null;
    if (this.hasGoogleInitialSyncRetryBtnTarget) {
      this.googleInitialSyncRetryBtnTarget.hidden = true;
      this.googleInitialSyncRetryBtnTarget.classList.add('hidden');
    }
    this.showGoogleAccountsStatus('');
  }

  private calendarSyncMessage(error: unknown): string {
    if (isCalendarSyncBusyError(error)) {
      return eventMessage('calendarUpdateAlreadyInProgress', resolveEventLocale());
    }
    const message = typeof error === 'string'
      ? error
      : isJinErrorDto(error) ? error.message : '';
    return /(?:^|[^a-z])(?:auth(?:entication|orization)?|oauth|re-auth)(?:$|[^a-z])/i.test(message)
      ? eventMessage('calendarNeedsAttention', resolveEventLocale())
      : eventMessage('calendarUpdateFailed', resolveEventLocale());
  }

  // ── Export action ─────────────────────────────────────────────────────────

  /**
   * submitExport — triggers export_files(dest, force).
   * Reads the dest path from exportDestInput and force flag from exportForceToggle.
   *
   * On code:2 (dest-collision): surfaces "Destination already exists" message.
   */
  async submitExport(): Promise<void> {
    const dest = this.exportDestInputTarget.value.trim();
    if (!dest) {
      const el = this.exportElements;
      renderExportError(el, 'Destination path is required.');
      return;
    }

    const force = this.exportForceToggleTarget.checked && this.exportCollisionDestination === dest;
    const el = this.exportElements;
    renderExportLoading(el);

    try {
      const dto = await exportFiles(dest, force);
      renderExportResult(el, formatExportResult(dto));
      this.recordWorkspaceActivity(dto.verified ? `Export verified · ${dto.file_count} files` : `Export completed · ${dto.file_count} files`);
      this.resetExportOverwriteConsent();
    } catch (err: unknown) {
      if (isJinErrorDto(err)) {
        const message = formatExportError(err);
        renderExportError(el, message);
        // Surface the dest-collision affordance (force toggle hint)
        if (isExportDestCollision(err)) {
          this.exportCollisionDestination = dest;
          this.exportOverwriteOption()?.classList.remove('hidden');
        }
      } else {
        renderExportError(el, 'Unexpected error during export.');
      }
    }
  }

  async chooseExportDestination(): Promise<void> {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({ directory: true, multiple: false, title: 'Choose export folder' });
      if (!selected) return;
      this.exportDestInputTarget.value = typeof selected === 'string' ? selected : selected[0];
      this.resetExportOverwriteConsent();
      this.exportDestInputTarget.focus();
    } catch (error: unknown) {
      renderExportError(this.exportElements, isJinErrorDto(error) ? error.message : 'Could not choose an export folder.');
    }
  }

  resetExportOverwriteConsent(): void {
    this.exportCollisionDestination = null;
    this.exportForceToggleTarget.checked = false;
    this.exportOverwriteOption()?.classList.add('hidden');
  }

  private exportOverwriteOption(): HTMLElement | null {
    return this.exportForceToggleTarget.closest<HTMLElement>('[aria-label="Force overwrite option"]');
  }

  /** Load a read-only inventory. A full consistency check is always opt-in. */
  async loadDatabaseHealth(): Promise<void> {
    if (!this.hasDatabaseHealthStatusTarget || !this.isDatabaseHealthPaneActive()) return;
    const generation = ++this.databaseHealthOperationGeneration;
    this.setDatabaseHealthBusy(true, 'Loading local details…');
    this.clearDatabaseHealthError();
    try {
      const report = await databaseHealth();
      if (generation !== this.databaseHealthOperationGeneration) return;
      this.databaseHealthHasFullCheck = false;
      this.databaseHealthSnapshot = report;
      this.renderDatabaseHealth(report);
    } catch (error: unknown) {
      if (generation !== this.databaseHealthOperationGeneration) return;
      this.databaseHealthHasFullCheck = false;
      this.databaseHealthSnapshot = null;
      this.databaseHealthStatusTarget.textContent = 'Inventory unavailable';
      this.databaseHealthStatusTarget.dataset.status = 'unavailable';
      this.databaseHealthScopeTarget.textContent = 'Local database details could not be read.';
      this.databaseHealthStoresTarget.replaceChildren();
      this.databaseHealthCopyBtnTarget.disabled = true;
      this.showDatabaseHealthError('Jin could not read database details. Check access to this folder and try again. No repair was attempted.');
    } finally {
      if (generation === this.databaseHealthOperationGeneration) this.setDatabaseHealthBusy(false);
    }
  }

  async checkDatabaseHealth(): Promise<boolean> {
    if (!this.hasDatabaseHealthStatusTarget) return false;
    const generation = ++this.databaseHealthOperationGeneration;
    this.setDatabaseHealthBusy(true, 'Checking databases…');
    this.clearDatabaseHealthError();
    this.databaseHealthResultTarget.textContent = '';
    try {
      const report = await checkDatabaseHealth();
      if (generation !== this.databaseHealthOperationGeneration) return false;
      this.databaseHealthHasFullCheck = true;
      this.databaseHealthSnapshot = report;
      this.renderDatabaseHealth(report);
      const overview = reportOverview(report);
      this.databaseHealthResultTarget.textContent = overview.status === 'ok'
        ? 'Full database check completed.'
        : 'Full database check completed. Review the results below.';
      return true;
    } catch (error: unknown) {
      if (generation !== this.databaseHealthOperationGeneration) return false;
      this.databaseHealthHasFullCheck = false;
      this.databaseHealthSnapshot = null;
      this.databaseHealthStatusTarget.textContent = 'Check failed';
      this.databaseHealthStatusTarget.dataset.status = 'attention';
      this.databaseHealthStoresTarget.replaceChildren();
      this.databaseHealthCopyBtnTarget.disabled = true;
      this.showDatabaseHealthError('Jin could not complete the database check. Try again when this folder is available. No repair was attempted.');
      return false;
    } finally {
      if (generation === this.databaseHealthOperationGeneration) this.setDatabaseHealthBusy(false);
    }
  }

  async copyDatabaseHealthReport(): Promise<void> {
    if (!this.databaseHealthSnapshot) return;
    const report = databaseHealthReportText(this.databaseHealthSnapshot, this.databaseHealthHasFullCheck);
    try {
      await navigator.clipboard.writeText(report);
      this.databaseHealthResultTarget.textContent = 'Redacted report copied. It contains no paths, record content, or account identifiers.';
    } catch {
      this.clearDatabaseHealthError();
      const fallback = document.createElement('textarea');
      fallback.className = 'database-health__copy-fallback';
      fallback.readOnly = true;
      fallback.value = report;
      fallback.setAttribute('aria-label', 'Redacted database health report for manual copy');
      this.databaseHealthResultTarget.replaceChildren(fallback);
      fallback.focus();
      fallback.select();
    }
  }

  private isDatabaseHealthPaneActive(): boolean {
    return this.databaseHealthStatusTarget.closest<HTMLElement>('[data-settings-pane-key="database-health"]')?.hidden === false;
  }

  private setDatabaseHealthBusy(busy: boolean, status?: string): void {
    this.databaseHealthCheckBtnTarget.disabled = busy;
    this.databaseHealthCopyBtnTarget.disabled = busy || !this.databaseHealthSnapshot;
    if (busy && status) this.databaseHealthStatusTarget.textContent = status;
  }

  private renderDatabaseHealth(report: DatabaseHealthReportDto): void {
    const overview = reportOverview(report);
    const total = report.stores.reduce((sum, store) => sum + store.bytes.total, 0);
    this.databaseHealthStatusTarget.textContent = overview.text;
    this.databaseHealthStatusTarget.dataset.status = overview.status;
    this.databaseHealthCheckedAtTarget.textContent = this.databaseHealthHasFullCheck
      ? `Last checked ${this.latestDatabaseCheckTime(report) ?? 'unavailable'}`
      : 'No full check yet';
    this.databaseHealthScopeTarget.textContent = report.storageMode === 'portable'
      ? 'Portable storage · local databases are kept on this device, separate from the workspace.'
      : 'Workspace storage · local databases are kept in the workspace folder.';
    this.databaseHealthMessageTarget.textContent = this.databaseHealthHasFullCheck
      ? 'Each present database was checked independently. A database that has not been created is not an error.'
      : 'Inventory only. Run a full check to verify database consistency.';
    this.databaseHealthCopyBtnTarget.disabled = false;
    this.databaseHealthCheckBtnTarget.textContent = this.databaseHealthHasFullCheck ? 'Check again' : 'Check databases';
    this.databaseHealthStoresTarget.replaceChildren(
      this.databaseCapacityBreakdown(report.stores, total),
      ...report.stores.map(store => this.databaseStoreRow(store)),
    );
    initIcons(this.databaseHealthStoresTarget);
    const needsReview = this.databaseHealthHasFullCheck && report.stores.some(store =>
      (store.check.state === 'attention' || store.check.state === 'unavailable') && !store.repair.canPrepareRepair,
    );
    const needsSyncWarning = this.databaseHealthHasFullCheck && report.storageMode === 'legacy' && report.stores.some(store => store.repair.canPrepareRepair);
    this.databaseHealthGuidanceTarget.hidden = !needsReview && !needsSyncWarning;
    if (needsReview || needsSyncWarning) {
      this.databaseHealthGuidanceTarget.replaceChildren(this.databaseHealthGuidance(needsReview, needsSyncWarning));
    } else {
      this.databaseHealthGuidanceTarget.replaceChildren();
    }
    this.renderPortableMigration(report.storageMode);
  }

  private renderPortableMigration(storageMode: 'legacy' | 'portable'): void {
    if (!this.hasPortableMigrationTarget) return;
    this.portableMigrationTarget.hidden = storageMode !== 'legacy';
    if (storageMode !== 'legacy') return;
    if (this.portableMigrationComplete) {
      this.portableMigrationSummaryTarget.textContent = 'Verified portable workspace ready. Switch only when you are ready.';
      this.portableMigrationExclusionsTarget.replaceChildren();
      this.portableMigrationExclusionsGroupTarget.hidden = true;
      this.portableMigrationPreviewBtnTarget.hidden = true;
      this.portableMigrationChooseBtnTarget.hidden = true;
      this.portableMigrationRunBtnTarget.hidden = true;
      this.portableMigrationSwitchBtnTarget.hidden = !this.portableMigrationPreparedDestination;
      this.portableMigrationSwitchBtnTarget.disabled = !this.portableMigrationPreparedDestination;
      return;
    }
    const preview = this.portableMigrationPreview;
    if (!preview) {
      this.portableMigrationSummaryTarget.textContent = 'Preview what Jin can copy to a new, empty folder. Your current workspace stays unchanged.';
      this.portableMigrationExclusionsTarget.replaceChildren();
      this.portableMigrationExclusionsGroupTarget.hidden = true;
      this.portableMigrationPreviewBtnTarget.hidden = false;
      this.portableMigrationPreviewBtnTarget.textContent = 'Choose new empty folder…';
      this.portableMigrationChooseBtnTarget.disabled = true;
      this.portableMigrationRunBtnTarget.disabled = true;
      this.portableMigrationSwitchBtnTarget.disabled = !this.portableMigrationPreparedDestination;
      this.portableMigrationChooseBtnTarget.hidden = true;
      this.portableMigrationRunBtnTarget.hidden = true;
      this.portableMigrationSwitchBtnTarget.hidden = !this.portableMigrationPreparedDestination;
      return;
    }
    const files = preview.canonical.files;
    const contents = `${preview.canonical.notes} notes · ${preview.canonical.tasks} tasks · ${preview.canonical.events} events · ${preview.canonical.attachments} attachments`;
    this.portableMigrationSummaryTarget.textContent = preview.canPrepareMigration
      ? `${files} workspace file${files === 1 ? '' : 's'} can be copied to ${preview.destinationLabel}. ${contents}. The source workspace will stay unchanged.`
      : 'Migration is not ready yet. Finish local notification or pending outbox work, resolve workspace conflicts, then preview again.';
    this.portableMigrationExclusionsTarget.replaceChildren(...preview.excludedOperational.map(item => {
      const line = document.createElement('li'); line.textContent = item; return line;
    }));
    this.portableMigrationExclusionsGroupTarget.hidden = preview.excludedOperational.length === 0;
    this.portableMigrationPreviewBtnTarget.hidden = true;
    this.portableMigrationChooseBtnTarget.disabled = false;
    this.portableMigrationRunBtnTarget.disabled = !preview.canPrepareMigration || !preview.confirmationId || !this.portableMigrationDestination;
    this.portableMigrationSwitchBtnTarget.disabled = !this.portableMigrationPreparedDestination;
    this.portableMigrationChooseBtnTarget.hidden = false;
    this.portableMigrationRunBtnTarget.hidden = !preview.canPrepareMigration || !this.portableMigrationDestination;
    this.portableMigrationSwitchBtnTarget.hidden = !this.portableMigrationPreparedDestination;
  }

  async previewPortableMigration(destination: string): Promise<void> {
    this.portableMigrationPreviewBtnTarget.disabled = true;
    this.portableMigrationErrorTarget.classList.add('hidden');
    this.portableMigrationPreparedDestination = null;
    this.portableMigrationComplete = false;
    try {
      this.portableMigrationPreview = await previewPortableMigration(destination);
      this.portableMigrationDestination = destination;
      this.renderPortableMigration('legacy');
      this.portableMigrationStatusTarget.textContent = this.portableMigrationPreview.canPrepareMigration
        ? `Selected folder is ready to review. Nothing has been copied.`
        : 'Pending local notification or outbox actions need attention. Finish them, then choose a folder again.';
      if (this.portableMigrationPreview.canPrepareMigration) this.portableMigrationRunBtnTarget.focus();
    } catch (error: unknown) {
      this.portableMigrationPreview = null;
      this.portableMigrationDestination = null;
      this.portableMigrationPreparedDestination = null;
      this.portableMigrationComplete = false;
      this.renderPortableMigration('legacy');
      this.portableMigrationSummaryTarget.textContent = 'Jin could not prepare a migration preview. Your current workspace was not changed.';
      this.portableMigrationStatusTarget.textContent = 'Preview did not complete. Nothing was copied or switched.';
      this.portableMigrationErrorTarget.textContent = this.portableMigrationPreviewAdvice(error);
      this.portableMigrationErrorTarget.classList.remove('hidden');
    } finally { this.portableMigrationPreviewBtnTarget.disabled = false; }
  }

  private portableMigrationPreviewAdvice(error: unknown): string {
    const message = isJinErrorDto(error) ? error.message.toLowerCase() : '';
    if (message.includes('empty')) return 'Choose a new empty folder, then preview again.';
    if (message.includes('space') || message.includes('disk')) return 'Make space on this device, then choose a new empty folder and preview again.';
    if (message.includes('unsafe') || message.includes('inside')) return 'Choose a different empty folder outside the current workspace, then preview again.';
    return 'Try again after local storage is available.';
  }

  async choosePortableMigrationDestination(): Promise<void> {
    try {
      const destination = await chooseExistingVaultFolder();
      if (!destination) return;
      this.portableMigrationStatusTarget.textContent = 'Checking the selected folder before copying.';
      await this.previewPortableMigration(destination);
    } catch {
      this.portableMigrationErrorTarget.textContent = 'Jin could not use that folder. Choose another empty folder.';
      this.portableMigrationErrorTarget.classList.remove('hidden');
    }
  }

  confirmPortableMigration(): void {
    const preview = this.portableMigrationPreview;
    const destination = this.portableMigrationDestination;
    if (!preview?.canPrepareMigration || !preview.confirmationId || !destination) return;
    this.portableMigrationDialog?.destroy();
    this.portableMigrationDialog = new ConfirmDialog({
      title: 'Create portable workspace',
      message: `${preview.canonical.files} workspace file${preview.canonical.files === 1 ? '' : 's'} will be copied and verified in ${preview.destinationLabel}. Your source workspace stays unchanged. Search indexes, Notification Center history, reminder delivery, calendar connection state, and credentials are not copied. Calendar accounts will need reconnecting after you switch. Close other Jin instances before copying. Jin will not switch workspaces, restart, or contact a provider.`,
      checkboxLabel: preview.externalSyncPauseRequired ? 'External file sync is paused or isn’t used for this transition.' : undefined,
      confirmLabel: 'Copy and verify', variant: 'default',
      failureMessage: 'Confirm that external file sync is paused or not used before copying.',
      onConfirm: async (acknowledged) => {
        if (preview.externalSyncPauseRequired && !acknowledged) throw new Error('Confirm that external file sync is paused or not used before copying.');
        let result;
        try { result = await migrateToPortableWorkspace(destination, preview.confirmationId!); }
        catch (error: unknown) {
          const runtimeUnavailable = isJinErrorDto(error)
            && error.message === 'The files were verified and copied, but Jin could not prepare the local index. Your original workspace is still selected.';
          this.portableMigrationPreview = null;
          this.portableMigrationDestination = null;
          this.portableMigrationPreparedDestination = null;
          this.portableMigrationComplete = false;
          this.renderPortableMigration('legacy');
          this.portableMigrationStatusTarget.textContent = runtimeUnavailable
            ? 'The verified copy was not selected.'
            : 'Copy did not complete. Nothing was switched.';
          this.portableMigrationErrorTarget.textContent = runtimeUnavailable
            ? 'The files were verified and copied, but Jin could not prepare the local index. Your original workspace is still selected. Check local storage, then open the verified copy from Files & backups.'
            : 'Jin could not verify the copy. Your current workspace was not changed. Choose a folder again to create a new preview.';
          this.portableMigrationErrorTarget.classList.remove('hidden');
          return;
        }
        if (!result.migrated) {
          this.portableMigrationPreview = null;
          this.portableMigrationDestination = null;
          this.portableMigrationPreparedDestination = null;
          this.portableMigrationComplete = false;
          this.renderPortableMigration('legacy');
          this.portableMigrationStatusTarget.textContent = 'Copy did not complete. Nothing was switched.';
          this.portableMigrationErrorTarget.textContent = 'Jin could not verify the copy. Your current workspace was not changed. Choose a folder again to create a new preview.';
          this.portableMigrationErrorTarget.classList.remove('hidden');
          return;
        }
        this.portableMigrationStatusTarget.textContent = `${result.canonicalFiles} workspace file${result.canonicalFiles === 1 ? '' : 's'} copied and verified. Jin has not switched workspaces or reconnected calendars. Select “Switch to this workspace” when you are ready. Calendar credentials will need reconnecting.`;
        this.portableMigrationPreparedDestination = destination;
        this.portableMigrationDestination = null;
        this.portableMigrationComplete = true;
        this.renderPortableMigration('legacy');
      }, onClose: () => { this.portableMigrationDialog = null; },
    });
    this.portableMigrationDialog.open();
  }

  async switchToPortableMigration(): Promise<void> {
    if (!this.portableMigrationPreparedDestination) return;
    this.portableMigrationSwitchBtnTarget.disabled = true;
    try {
      this.portableMigrationStatusTarget.textContent = 'Switching to the verified workspace. Jin will restart if needed.';
      await switchVerifiedPortableWorkspace(this.portableMigrationPreparedDestination);
    } catch {
      this.portableMigrationPreparedDestination = null;
      this.portableMigrationDestination = null;
      this.portableMigrationPreview = null;
      this.portableMigrationComplete = false;
      this.renderPortableMigration('legacy');
      this.portableMigrationStatusTarget.textContent = 'The portable copy was not selected.';
      this.portableMigrationErrorTarget.textContent = 'Jin could not confirm the copy is still current. Your original workspace stays selected. Check both folders before making another copy.';
      this.portableMigrationErrorTarget.classList.remove('hidden');
    }
  }

  private latestDatabaseCheckTime(report: DatabaseHealthReportDto): string | null {
    const checked = report.stores
      .map(store => store.check.checkedAt)
      .filter((value): value is string => Boolean(value));
    if (checked.length === 0) return null;
    return new Intl.DateTimeFormat(undefined, {
      month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
    }).format(new Date(checked.sort().at(-1)!));
  }

  private databaseCapacityBreakdown(stores: DatabaseStoreHealthDto[], total: number): HTMLElement {
    const section = document.createElement('section');
    section.className = 'database-health__capacity';
    const heading = document.createElement('div');
    heading.className = 'database-health__capacity-heading';
    const amount = document.createElement('strong');
    amount.textContent = formatBytes(total);
    const label = document.createElement('span');
    label.textContent = 'local database storage';
    heading.append(amount, label);
    const bar = document.createElement('div');
    bar.className = 'database-health__capacity-bar';
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', `Total local database storage ${formatBytes(total)}`);
    for (const store of stores.filter(store => store.presence === 'present' && store.bytes.total > 0)) {
      const segment = document.createElement('span');
      segment.className = 'database-health__capacity-segment';
      segment.dataset.store = store.id;
      segment.style.flexGrow = String(store.bytes.total);
      segment.title = `${store.label}: ${formatBytes(store.bytes.total)}`;
      bar.appendChild(segment);
    }
    if (!bar.childElementCount) bar.classList.add('is-empty');
    const legend = document.createElement('div');
    legend.className = 'database-health__capacity-legend';
    for (const store of stores.filter(store => store.presence === 'present' && store.bytes.total > 0)) {
      const item = document.createElement('span');
      item.className = 'database-health__capacity-legend-item';
      item.dataset.store = store.id;
      const marker = document.createElement('span');
      marker.className = 'database-health__capacity-marker';
      marker.dataset.store = store.id;
      marker.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = `${store.label} ${formatBytes(store.bytes.total)}`;
      item.append(marker, label);
      legend.append(item);
    }
    section.append(heading, bar, legend);
    return section;
  }

  private databaseStoreRow(store: DatabaseStoreHealthDto): HTMLElement {
    const row = document.createElement('section');
    row.className = 'database-health__store';
    row.dataset.status = store.check.state;
    const heading = document.createElement('div');
    heading.className = 'database-health__store-heading';
    const name = document.createElement('strong');
    name.textContent = store.label;
    const nameGroup = document.createElement('span');
    nameGroup.className = 'database-health__store-name';
    const identity = document.createElement('span');
    identity.className = 'database-health__store-identity';
    identity.dataset.store = store.id;
    identity.setAttribute('aria-hidden', 'true');
    const storeIcon = document.createElement('i');
    storeIcon.dataset.lucide = DATABASE_STORE_ICONS[store.id];
    identity.append(storeIcon);
    const identityText = document.createElement('span');
    identityText.className = 'database-health__store-name-text';
    identityText.append(name);
    const health = document.createElement('span');
    health.className = 'database-health__store-health';
    health.dataset.status = store.check.state;
    const healthIcon = document.createElement('i');
    healthIcon.dataset.lucide = DATABASE_HEALTH_ICONS[store.check.state];
    healthIcon.setAttribute('aria-hidden', 'true');
    const healthText = document.createElement('span');
    healthText.textContent = store.presence === 'missing' ? 'Not created' : checkLabel(store.check.state);
    health.append(healthIcon, healthText);
    nameGroup.append(identity, identityText);
    const usefulStatistics = store.statistics.filter(statistic => statistic.id !== 'pageCount' && statistic.id !== 'pageSizeBytes' && statistic.value > 0);
    if (usefulStatistics.length) {
      const counts = document.createElement('span');
      counts.className = 'database-health__store-counts';
      counts.textContent = usefulStatistics
        .map(statistic => statisticCountText(statistic).replace(/^\d+/, statistic.value.toLocaleString()))
        .join(' · ');
      identityText.append(counts);
    }
    if (store.presence !== 'missing') {
      const facts = document.createElement('span');
      facts.className = 'database-health__store-facts';
      const size = document.createElement('span');
      size.textContent = store.presence === 'unavailable'
        ? 'Unavailable'
        : storeSummary(store);
      facts.append(size, health);
      heading.append(nameGroup, facts);
    } else {
      identityText.append(health);
      heading.append(nameGroup);
    }
    row.append(heading);
    if (store.presence === 'present') {
      const details = document.createElement('details');
      details.className = 'database-health__store-details';
      const summary = document.createElement('summary');
      summary.textContent = 'Technical details';
      const chevron = document.createElement('span');
      chevron.className = 'jin-chevron jin-chevron--disclosure';
      chevron.dataset.direction = 'right';
      chevron.setAttribute('aria-hidden', 'true');
      summary.append(chevron);
      details.append(summary);
      const statistics = document.createElement('dl');
      statistics.className = 'database-health__statistics';
      const bytes = [
        ['Main database', formatBytes(store.bytes.main)],
        ['Write-ahead log', formatBytes(store.bytes.wal)],
        ['Shared memory', formatBytes(store.bytes.shm)],
      ];
      for (const [label, value] of bytes) {
        const term = document.createElement('dt');
        term.textContent = label;
        const amount = document.createElement('dd');
        amount.textContent = value;
        statistics.append(term, amount);
      }
      for (const statistic of store.statistics) {
        const term = document.createElement('dt');
        const label = statisticLabel(statistic);
        term.textContent = `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
        const value = document.createElement('dd');
        value.textContent = statistic.id === 'pageSizeBytes' ? formatBytes(statistic.value) : statistic.value.toLocaleString();
        statistics.append(term, value);
      }
      details.append(statistics);
      if (store.check.integrityIssueCount !== null || store.check.foreignKeyIssueCount !== null) {
        const detail = document.createElement('p');
        detail.className = 'database-health__check-detail database-health__integrity-summary';
        const findings = [
          store.check.integrityIssueCount !== null ? `Integrity issues ${store.check.integrityIssueCount}` : null,
          store.check.foreignKeyIssueCount !== null ? `Foreign-key issues ${store.check.foreignKeyIssueCount}` : null,
        ].filter((value): value is string => value !== null);
        findings.forEach((finding, index) => {
          if (index > 0) detail.append(' · ');
          const item = document.createElement('span');
          item.textContent = finding;
          detail.append(item);
        });
        details.append(detail);
      }
      if (store.check.message) {
        const detail = document.createElement('p');
        detail.className = 'database-health__check-detail';
        const safeMessage = this.safeDatabaseDiagnostic(store.check.message);
        if (safeMessage) {
          detail.textContent = safeMessage;
          details.append(detail);
        }
      }
      row.append(details);
    }
    if (!store.repair.canPrepareRepair && store.repair.reason) {
      const detail = document.createElement('p');
      detail.className = 'database-health__check-detail';
      const reason = store.repair.reason.toLowerCase();
      detail.textContent = store.repair.reason === 'Jin cannot safely merge this notification diagnostic history. Keep originals and backups, then copy this report for support.'
        ? store.repair.reason
        : reason.includes('queued response') || reason.includes('pending')
        ? 'Jin could not match local notification and calendar work safely. Let that pending work settle, then check again. Do not resend an RSVP from this page.'
        : 'No automatic repair is available for this database.';
      row.append(detail);
    }
    if (store.repair.recurrence?.state === 'returned') {
      const detail = document.createElement('p');
      detail.className = 'database-health__check-detail';
      const repaired = store.repair.recurrence.repairedAt ? new Date(store.repair.recurrence.repairedAt).toLocaleString() : 'an earlier repair';
      const detected = store.repair.recurrence.detectedAt ? new Date(store.repair.recurrence.detectedAt).toLocaleString() : 'this check';
      detail.textContent = `Previously repaired damage is present again. Repaired on ${repaired}. Detected on ${detected}. Jin cannot determine what changed it.`;
      row.append(detail);
    } else if (store.repair.recurrence?.state === 'unavailable') {
      const detail = document.createElement('p'); detail.className = 'database-health__check-detail';
      detail.textContent = 'Jin cannot read prior repair history on this device.'; row.append(detail);
    }
    const queuedResponses = store.repair.queuedResponseCount ?? 0;
    if (store.repair.pendingRecovery && queuedResponses > 0) {
      const detail = document.createElement('p'); detail.className = 'database-health__check-detail';
      detail.textContent = `${queuedResponses} queued calendar response${queuedResponses === 1 ? '' : 's'} will remain queued. Jin will not send, retry, cancel, or change ${queuedResponses === 1 ? 'it' : 'them'}.`; row.append(detail);
    }
    if (this.databaseHealthHasFullCheck && store.check.state === 'attention' && store.repair.kind === 'repairNotificationCenter' && store.repair.canPrepareRepair && store.repair.confirmationId) {
      const repair = document.createElement('button');
      repair.type = 'button';
      repair.className = 'btn-secondary tap-target database-health__repair';
      repair.textContent = 'Repair Notification Center';
      repair.addEventListener('click', () => this.confirmNotificationCenterRepair(store));
      row.append(repair);
    }
    if (this.databaseHealthHasFullCheck && store.check.state === 'attention' && store.repair.kind === 'rebuildIndex' && store.repair.canPrepareRepair) {
      const rebuild = document.createElement('button');
      rebuild.type = 'button';
      rebuild.className = 'btn-secondary tap-target database-health__repair';
      rebuild.textContent = 'Rebuild local search index';
      rebuild.addEventListener('click', () => this.confirmIndexRebuild());
      row.append(rebuild);
    }
    return row;
  }

  private confirmNotificationCenterRepair(store: DatabaseStoreHealthDto): void {
    const confirmationId = store.repair.confirmationId;
    if (!confirmationId) return;
    const queuedResponses = store.repair.queuedResponseCount ?? 0;
    this.databaseHealthRepairDialog?.destroy();
    const needsSyncAcknowledgement = this.databaseHealthSnapshot?.storageMode === 'legacy';
    this.databaseHealthRepairDialog = new ConfirmDialog({
      title: 'Repair notification center',
      message: `Rebuild affected notification indexes with a verified private backup? Invitations and history are preserved.${store.repair.duplicateDiagnostics > 0 ? ` ${store.repair.duplicateDiagnostics} older duplicate diagnostic record${store.repair.duplicateDiagnostics === 1 ? '' : 's'} will be removed.` : ''}${queuedResponses > 0 ? ` ${queuedResponses} queued calendar response${queuedResponses === 1 ? '' : 's'} will remain queued. Jin will not send, retry, cancel, or change ${queuedResponses === 1 ? 'it' : 'them'}.` : ' Jin will refuse the repair while related notification or sync work is pending.'}`,
      checkboxLabel: needsSyncAcknowledgement ? 'External file sync is paused or isn’t used for this folder.' : undefined,
      confirmLabel: 'Repair and recheck',
      variant: 'danger',
      icon: 'alert-triangle',
      onConfirm: async (acknowledged) => {
        if (needsSyncAcknowledgement && !acknowledged) throw new Error('Confirm that external file sync is paused or not used before repairing.');
        let result;
        try { result = await repairNotificationCenter(confirmationId); }
        catch { throw new Error('Repair was not performed. Run a new full check after pending work has finished.'); }
        if (!result.repaired || !result.validation.integrityOk || result.validation.foreignKeyViolations > 0) {
          throw new Error('Jin could not verify the notification-center repair. No success was recorded.');
        }
        if (!await this.checkDatabaseHealth()) {
          this.databaseHealthResultTarget.textContent = 'Notification center repair completed, but the follow-up check did not complete. No calendar response was sent, retried, cancelled, or changed.';
          return;
        }
        const queued = result.queuedResponsesPreserved ?? 0;
        const pending = queued > 0 ? ` ${queued} queued calendar response${queued === 1 ? ' remains' : ' remain'} queued. No calendar request was made.` : '';
        const receipt = result.recurrenceReceiptRecorded === true ? ' Jin recorded a local repair receipt to recognise this exact damage if it returns.' : ' Jin could not record a local repair receipt.';
        this.databaseHealthResultTarget.textContent = result.backupLocation
          ? `Notification center repaired and rechecked. ${result.duplicateDiagnosticsRemoved} duplicate diagnostic record${result.duplicateDiagnosticsRemoved === 1 ? '' : 's'} removed. Recovery backup: ${result.backupLocation}${result.backupCreatedAt ? `, ${new Date(result.backupCreatedAt).toLocaleString()}` : ''}.${pending}${receipt} You can check again at any time.`
          : `Notification center repaired and rechecked.${pending}${receipt} You can check again at any time.`;
      },
      onClose: () => { this.databaseHealthRepairDialog = null; },
    });
    this.databaseHealthRepairDialog.open();
  }

  private confirmIndexRebuild(): void {
    this.databaseHealthRepairDialog?.destroy();
    const needsSyncAcknowledgement = this.databaseHealthSnapshot?.storageMode === 'legacy';
    this.databaseHealthRepairDialog = new ConfirmDialog({
      title: 'Rebuild local search index',
      message: 'Rebuild the derived search index? Canonical notes, tasks, and events are preserved. Jin will refuse while the workspace needs attention.',
      checkboxLabel: needsSyncAcknowledgement ? 'External file sync is paused or isn’t used for this folder.' : undefined,
      confirmLabel: 'Rebuild and recheck',
      variant: 'danger',
      icon: 'alert-triangle',
      onConfirm: async (acknowledged) => {
        if (needsSyncAcknowledgement && !acknowledged) throw new Error('Confirm that external file sync is paused or not used before rebuilding.');
        let result;
        try { result = await rebuildDatabaseIndex(); }
        catch { throw new Error('Rebuild was not performed. Check the workspace, then run a new full check.'); }
        if (!result.rebuilt) throw new Error('Jin did not confirm that the local search index was rebuilt.');
        if (!await this.checkDatabaseHealth()) {
          this.databaseHealthResultTarget.textContent = 'Local search index rebuild completed, but the follow-up check did not complete.';
          return;
        }
        this.databaseHealthResultTarget.textContent = `Local search index rebuilt and rechecked. Canonical workspace files were unchanged. Completed ${new Date(result.completedAt).toLocaleString()}. You can check again at any time.`;
      },
      onClose: () => { this.databaseHealthRepairDialog = null; },
    });
    this.databaseHealthRepairDialog.open();
  }

  private databaseHealthGuidance(needsReview: boolean, needsSyncWarning: boolean): DocumentFragment {
    const fragment = document.createDocumentFragment();
    const heading = document.createElement('h3');
    heading.className = 'settings-section__heading';
    heading.textContent = 'Before a repair';
    const copy = document.createElement('p');
    copy.className = 'text-callout';
    copy.textContent = needsReview
      ? 'No automatic repair is available for this database. Keep originals and backups, then copy this report for support.'
      : 'Pause external file sync before applying the available local repair.';
    if (needsReview && needsSyncWarning) copy.textContent += ' Pause external file sync before applying any available local repair.';
    fragment.append(heading, copy);
    return fragment;
  }

  private safeDatabaseDiagnostic(message: string): string | null {
    const normalized = message.toLowerCase();
    if (normalized.includes('busy') || normalized.includes('locked')) return 'This database is busy. Wait for current work to finish, then check again.';
    if (normalized.includes('pending notification')) return 'Notification work is pending. Wait for it to finish, then run a new full check.';
    if (normalized.includes('expired') || normalized.includes('changed plan')) return 'The repair plan changed or expired. Run a new full check before retrying.';
    if (normalized.includes('validation') || normalized.includes('backup')) return 'Jin could not verify a repair safely. Keep the original database and copy this report for support.';
    return null;
  }

  private showDatabaseHealthError(message: string): void {
    this.databaseHealthErrorTarget.textContent = message;
    this.databaseHealthErrorTarget.classList.remove('hidden');
  }

  private clearDatabaseHealthError(): void {
    this.databaseHealthErrorTarget.textContent = '';
    this.databaseHealthErrorTarget.classList.add('hidden');
  }

  /** Check only what Jin can inspect locally. Cloud-provider progress is not available to the app. */
  async checkWorkspace(userInitiated = true): Promise<void> {
    if (!this.hasWorkspaceStatusTarget) return;
    if (!userInitiated && !this.isWorkspacePaneActive()) return;
    const generation = ++this.workspaceOperationGeneration;
    this.setWorkspaceBusy(true);
    try {
      const status = await workspaceStatus();
      if (generation !== this.workspaceOperationGeneration) return;
      this.renderWorkspaceStatus(status);
      if (userInitiated) this.recordWorkspaceActivity(status.status === 'ready' ? 'Workspace checked' : 'Workspace needs attention');
    } catch (error: unknown) {
      if (generation !== this.workspaceOperationGeneration) return;
      this.workspaceStatusTarget.textContent = 'Check failed';
      this.workspaceStatusTarget.dataset.status = 'attention';
      this.workspaceMessageTarget.textContent = isJinErrorDto(error) ? error.message : 'Jin could not read the workspace. Your files were not changed.';
      if (userInitiated) this.recordWorkspaceActivity('Workspace check failed');
    } finally {
      if (generation === this.workspaceOperationGeneration) this.setWorkspaceBusy(false);
    }
  }

  async refreshWorkspaceProjection(): Promise<void> {
    if (!this.hasWorkspaceStatusTarget) return;
    const generation = ++this.workspaceOperationGeneration;
    this.setWorkspaceBusy(true);
    try {
      const status = await refreshWorkspaceProjection();
      if (generation !== this.workspaceOperationGeneration) return;
      this.renderWorkspaceStatus(status);
      this.recordWorkspaceActivity(status.status === 'ready' ? 'Local index refreshed' : 'Refresh paused for review');
    } catch (error: unknown) {
      if (generation !== this.workspaceOperationGeneration) return;
      this.workspaceStatusTarget.textContent = 'Refresh failed';
      this.workspaceStatusTarget.dataset.status = 'attention';
      this.workspaceMessageTarget.textContent = isJinErrorDto(error) ? error.message : 'Jin could not refresh its local index. Your files were not changed.';
      this.recordWorkspaceActivity('Local refresh failed');
    } finally {
      if (generation === this.workspaceOperationGeneration) this.setWorkspaceBusy(false);
    }
  }

  async openWorkspaceFolder(): Promise<void> {
    try {
      await openWorkspaceFolder();
    } catch (error: unknown) {
      this.workspaceMessageTarget.textContent = isJinErrorDto(error) ? error.message : 'Could not open the workspace folder.';
    }
  }

  private setWorkspaceBusy(busy: boolean): void {
    this.workspaceCheckBtnTarget.disabled = busy;
    this.workspaceRefreshBtnTarget.disabled = busy || this.workspaceStatusTarget.dataset.status !== 'ready';
    this.workspaceOpenBtnTarget.disabled = busy;
    if (busy) this.workspaceStatusTarget.textContent = 'Checking…';
  }

  private isWorkspacePaneActive(): boolean {
    return this.workspaceStatusTarget.closest<HTMLElement>('[data-settings-pane-key="data-storage"]')?.hidden === false;
  }

  private renderWorkspaceStatus(status: WorkspaceStatusDto): void {
    const ready = status.status === 'ready';
    this.workspaceStatusTarget.textContent = ready ? 'Local files checked' : 'Needs attention';
    this.workspaceStatusTarget.dataset.status = status.status;
    this.workspaceCheckedAtTarget.textContent = new Date(status.checked_at).toLocaleString();
    this.workspaceFileCountTarget.textContent = String(status.canonical_file_count);
    this.workspaceModeTarget.textContent = status.portable ? 'Portable workspace' : 'Local workspace';
    this.workspaceMessageTarget.textContent = status.message ?? (ready
      ? status.canonical_file_count === 0 ? 'No records found on this device.' : ''
      : 'Jin left every file unchanged.');
    this.workspaceRefreshBtnTarget.disabled = !ready;
    this.workspaceConflictsTarget.replaceChildren();
    for (const conflict of status.conflicts) {
      const item = document.createElement('li');
      item.textContent = `${conflict.kind} ${conflict.id}: ${conflict.paths.join(' · ')}`;
      this.workspaceConflictsTarget.appendChild(item);
    }
    this.workspaceConflictsTarget.hidden = status.conflicts.length === 0;
    this.workspaceConflictGuidanceTarget.hidden = status.conflicts.length === 0;
  }

  private recordWorkspaceActivity(message: string): void {
    if (!this.hasWorkspaceStatusTarget) return;
    const item = document.createElement('li');
    item.textContent = `${new Date().toLocaleTimeString()} · ${message}`;
    this.workspaceActivityTarget.prepend(item);
    this.workspaceActivitySectionTarget.hidden = false;
    while (this.workspaceActivityTarget.children.length > 4) this.workspaceActivityTarget.lastElementChild?.remove();
  }

  // ── Store root (P1 sovereignty) ───────────────────────────────────────────

  /**
   * Switch to an initialized vault after the native picker returns a folder.
   */
  async changeStoreFolder(): Promise<void> {
    const btn = this.changeStoreFolderBtnTarget;
    const closeBtn = this.closeStoreBtnTarget;
    const status = this.changeStoreFolderStatusTarget;
    btn.disabled = true;
    closeBtn.disabled = true;
    status.textContent = '';
    status.removeAttribute('data-store-status');

    try {
      const path = await chooseExistingVaultFolder();
      if (!path) {
        btn.disabled = false;
        closeBtn.disabled = false;
        return;
      }
      status.textContent = 'Switching vault…';
      status.setAttribute('data-store-status', 'saved');
      await switchStoreRoot(path);
    } catch (err: unknown) {
      const message = isJinErrorDto(err) ? err.message : 'Could not change store folder.';
      status.textContent = message;
      status.setAttribute('data-store-status', 'error');
      btn.disabled = false;
      closeBtn.disabled = false;
    }
  }

  async closeStore(): Promise<void> {
    const status = this.changeStoreFolderStatusTarget;
    this.closeStoreBtnTarget.disabled = true;
    this.changeStoreFolderBtnTarget.disabled = true;
    status.textContent = 'Closing this vault and returning to setup…';
    status.setAttribute('data-store-status', 'saved');
    try {
      await closeStoreRoot();
    } catch (err: unknown) {
      status.textContent = isJinErrorDto(err) ? err.message : 'Could not close this vault.';
      status.setAttribute('data-store-status', 'error');
      this.closeStoreBtnTarget.disabled = false;
      this.changeStoreFolderBtnTarget.disabled = false;
    }
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private async loadAppConfig(): Promise<void> {
    try {
      const dto = await appConfig();
      renderAppInfo(this.infoElements, dto);
      this.timezoneInputTarget.value = dto.display_tz;
      this.comparisonTimezoneOneInputTarget.value = dto.comparison_tzs[0] ?? '';
      this.comparisonTimezoneTwoInputTarget.value = dto.comparison_tzs[1] ?? '';
    } catch (err: unknown) {
      // App config is non-critical; log only (don't block the settings view).
      console.warn('[SettingsController] could not load app config:', err);
    }
  }

  async saveTimezones(): Promise<void> {
    this.saveTimezonesBtnTarget.disabled = true;
    this.timezonesErrorTarget.textContent = '';
    this.timezonesStatusTarget.textContent = '';
    try {
      const comparisons = [this.comparisonTimezoneOneInputTarget.value, this.comparisonTimezoneTwoInputTarget.value].filter(Boolean);
      const dto = await setTimezones(this.timezoneInputTarget.value, comparisons);
      renderAppInfo(this.infoElements, dto);
      this.timezoneInputTarget.value = dto.display_tz;
      this.comparisonTimezoneOneInputTarget.value = dto.comparison_tzs[0] ?? '';
      this.comparisonTimezoneTwoInputTarget.value = dto.comparison_tzs[1] ?? '';
      this.timezonesStatusTarget.textContent = eventMessage('calendarTimezonesSaved');
      window.dispatchEvent(new CustomEvent('jin:timezones-changed', { detail: dto }));
    } catch (err: unknown) {
      this.timezonesErrorTarget.textContent = isJinErrorDto(err) ? err.message : eventMessage('calendarTimezonesSaveFailed');
    } finally { this.saveTimezonesBtnTarget.disabled = false; }
  }

  useDeviceTimezone(): void {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (timezone) this.timezoneInputTarget.value = timezone;
  }

  // ── Target getters ────────────────────────────────────────────────────────

  private get syncElements(): SettingsSyncElements {
    return {
      syncBtn: this.syncBtnTarget,
      syncLoadingState: this.syncLoadingStateTarget,
      syncResultDisplay: this.syncResultDisplayTarget,
      syncPulled: this.syncPulledTarget,
      syncPushed: this.syncPushedTarget,
      syncConflicts: this.syncConflictsTarget,
      syncResolved: this.syncResolvedTarget,
      syncStatus: this.syncStatusTarget,
      syncAuditLink: this.syncAuditLinkTarget,
      syncResolvedNotice: this.syncResolvedNoticeTarget,
      syncError: this.syncErrorTarget,
    };
  }

  private get exportElements(): SettingsExportElements {
    return {
      exportDestInput: this.exportDestInputTarget,
      exportForceToggle: this.exportForceToggleTarget,
      exportBtn: this.exportBtnTarget,
      exportLoadingState: this.exportLoadingStateTarget,
      exportResultDisplay: this.exportResultDisplayTarget,
      exportFileCount: this.exportFileCountTarget,
      exportDestDisplay: this.exportDestDisplayTarget,
      exportAuditIncluded: this.exportAuditIncludedTarget,
      exportVerified: this.exportVerifiedTarget,
      exportError: this.exportErrorTarget,
    };
  }

  private get infoElements(): SettingsInfoElements {
    return {
      infoRootPath: this.infoRootPathTarget,
      infoDisplayTz: this.infoDisplayTzTarget,
      infoCalendarId: this.infoCalendarIdTarget,
      infoSchemaVersion: this.infoSchemaVersionTarget,
    };
  }

  private get appearanceElements(): SettingsAppearanceElements {
    return {
      appearanceLight: this.appearanceLightTarget,
      appearanceDark: this.appearanceDarkTarget,
      appearanceAuto: this.appearanceAutoTarget,
      reduceTransparencyToggle: this.reduceTransparencyToggleTarget,
      increaseContrastToggle: this.increaseContrastToggleTarget,
      reduceMotionToggle: this.reduceMotionToggleTarget,
      textSizeRange: this.textSizeRangeTarget,
    };
  }
}
