/**
 * Hand-mirrored TypeScript DTOs for jin-core.
 *
 * These mirror the Rust structs in jin-core/src/dto/*.rs exactly.
 * A shape-sync test (src/__tests__/dto_shapes.test.ts) exercises the
 * load-bearing fields (originating_task, prep_notes) to catch silent drift.
 *
 * [ASSUMPTION A1] — field names verified against jin-core/src/dto/* at GUI-S0.
 * If a Rust DTO field changes, update the matching interface here and the shape test.
 */

// ── Shared types ───────────────────────────────────────────────────────────────

export interface LinkDto {
  edge_type: string;
  target: string;
}

/** Strict portable Notes frontmatter property vocabulary. */
export type PropertyValue = string | number | boolean | string[];

export interface CanonicalLinkDto {
  target_id: string;
  label: string;
  start: number;
  end: number;
}

export interface UnlinkedMentionDto {
  target_id: string;
  label: string;
  start: number;
  end: number;
}

export interface AssetEntry {
  sha256: string;
  mime: string;
  size: number;
  original_names: string[];
}

export interface AssetRepairReport {
  added: string[];
  missing: string[];
  invalid: string[];
}

/** Verified local image bytes; exposed without a filesystem path. */
export interface ResolvedImageAssetDto {
  mime: string;
  bytes: number[];
}

export interface OutgoingLinkDto {
  target_id: string;
  target_kind: string;
  label: string;
  edge_type: string;
}

export interface BacklinkDto {
  source_id: string;
  source_kind: string;
  edge_type: string;
  label: string;
}

// ── NoteDto ────────────────────────────────────────────────────────────────────

/** Mirrors jin-core/src/dto/note.rs NoteDto */
export interface NoteDto {
  id: string;
  title: string;
  status: string;
  created: string;
  updated: string;
  deleted_at: string | null;
  tags: string[];
  links: LinkDto[];
  backlinks: BacklinkDto[];
  outgoing_links?: OutgoingLinkDto[];
  /**
   * Full markdown body of the note.
   * `Some` / present on `get_note` (read fresh from disk, D3 Wave 1).
   * `None` / absent on `list_notes` (body is never stored in the index, D1).
   * [ASSUMPTION A1] — verified against jin-core/src/dto/note.rs at Wave 1.
   */
  body_markdown?: string | null;
  /**
   * Short plain-text excerpt (≤200 chars, whitespace-collapsed, D2 Wave 1).
   * `Some` / present on `list_notes` (populated at rebuild time).
   * `None` / absent on `get_note` / create / edit responses.
   */
  excerpt?: string | null;
  /**
   * Relative folder path using `/`-separated components (Wave 2A).
   * `""` means the Notes root.
   * Present on `list_notes` (populated from index) and `create_note` / `move_note`.
   * Absent (`null`) on `get_note` (reads model directly, no index row).
   */
  folder_path?: string | null;
  properties?: Record<string, PropertyValue> | null;
  revision?: number | null;
  canonical_links?: CanonicalLinkDto[];
  unlinked_mentions?: UnlinkedMentionDto[];
}

// ── FolderDto ──────────────────────────────────────────────────────────────────

/** Mirrors jin-core/src/dto/folder.rs FolderDto (Wave 2A) */
export interface FolderDto {
  /** Relative path using `/`-separated components; `""` = Notes root. */
  path: string;
  /** Display name: last path component, or "Notes" for root. */
  name: string;
  /** Number of non-deleted notes in this folder (from index union + fs scan). */
  note_count: number;
}

// ── Notes Collections ───────────────────────────────────────────────────────────

/**
 * Closed, declarative collection filter grammar. It intentionally has no raw
 * SQL, JavaScript, template, or query-expression escape hatch.
 */
export type CollectionFilterDto =
  | { op: 'all'; clauses: CollectionFilterDto[] }
  | { op: 'any'; clauses: CollectionFilterDto[] }
  | { op: 'not'; clause: CollectionFilterDto }
  | { op: 'status'; value: string }
  | { op: 'tag'; value: string }
  | { op: 'property_equals'; key: string; value: PropertyValue }
  | { op: 'has_link'; target_id: string }
  | { op: 'body_contains'; value: string };

export interface CollectionSortDto {
  field: 'created' | 'updated' | 'title' | 'id';
  direction: 'asc' | 'desc';
}

export interface CollectionQueryDto {
  version: number;
  filter: CollectionFilterDto;
  sort: CollectionSortDto[];
  limit?: number | null;
}

/** Portable collection document. Unknown top-level fields survive bridge edits. */
export interface CollectionDto {
  schema_version: number;
  id: string;
  name: string;
  query: CollectionQueryDto;
  view: Record<string, unknown>;
  [unknownField: string]: unknown;
}

/** Recovery-preview DTO; intentionally contains no local filesystem path. */
export interface NoteRevisionPreviewDto {
  revision: number;
  title: string;
  body_markdown: string;
  updated: string;
}

// ── TaskDto ────────────────────────────────────────────────────────────────────

export interface TaskBacklinkDto {
  source_id: string;
  source_kind: string;
  edge_type: string;
  label: string;
  source_title?: string | null;
}

/**
 * A reminder attached to a task (P2 storage; P10 surface).
 * Mirrors jin-core/src/dto/task.rs ReminderDto.
 */
export interface ReminderDto {
  kind: string; // "relative" | "absolute"
  value: string; // "-1h" | "-30m" | RFC-3339 timestamp
}

/** Mirrors jin-core/src/dto/task.rs TaskDto */
export interface TaskDto {
  id: string;
  title: string;
  status: string;
  priority: string;
  due: string | null;
  list: string;
  completed_at: string | null;
  deleted_at: string | null;
  created: string;
  updated: string;
  backlinks: TaskBacklinkDto[];
  /**
   * Task body (markdown). Populated on `get_task`; empty string on `list_tasks`.
   * Added in P1 body-fix. Use for display and editing in detail panel.
   */
  body?: string;
  // P2 fields
  /** Section within the task's list (null = "No Section"). Added in P2. */
  section_id?: string | null;
  board_column_id?: string | null;
  /** Tag slugs attached to this task. Added in P2. */
  tags?: string[];
  /** Fractional position key for manual sort. Added in P2. */
  position?: string;
  /** Reminders (stored only in v1; no firing). Added in P2. */
  reminders?: ReminderDto[];
  /**
   * S6 — id of the parent task, if this task is a subtask. `null`/absent = a
   * top-level task. Populated on BOTH `create_task`/`edit_task`/`set_task_status`
   * (from_model) AND `list_tasks`/`get_task` (from_row) — see jin-core/src/dto/task.rs.
   */
  parent?: string | null;
  /** M1 explicit agenda placement; null means no flexible marker. */
  agenda_bucket?: 'flexible' | null;
  recurrence?: TaskRecurrence | null;
  completion_history?: TaskCompletion[];
  recurrence_series?: TaskRecurrenceSeries | null;
  recurrence_instance?: TaskRecurrenceInstance | null;
  recurrence_exception?: boolean;
  recurrence_effect?: TaskRecurrenceEffect;

}

export type TaskRecurrenceMutationScope = 'this_occurrence' | 'this_and_following';
export interface TaskRecurrenceSeries {
  schema_version: number; series_id: string; enabled: boolean; revision: number;
  rule: TaskRecurrence; outstanding_task_id: string; upcoming_count?: number;
}
export interface TaskRecurrenceInstance {
  owner_task_id: string; series_id: string; revision: number; sequence: number;
  originally_scheduled_due: string; completion_predecessor_id?: string | null; detached: boolean;
}
export interface TaskRecurrenceEffect {
  created_ids: string[]; next_occurrence_id: string | null; next_due: string | null;
  preserved_exception_count: number; retired_count: number;
}

export interface TaskRecurrence {
  editor_preset?: 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly';
  series_id: string;
  frequency: 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval: number;
  weekdays: number[];
  mode: 'scheduled' | 'completion';
  end: { kind: 'never' } | { kind: 'until'; date: string } | { kind: 'count'; count: number };
  anchor_due: string;
  sequence: number;
}
export interface TaskCompletion { series_id: string; sequence: number; completed_at: string; due: string; }

// ── ListDto / SectionDto ───────────────────────────────────────────────────────

/** Mirrors jin-core/src/dto/list.rs SectionDto */
export interface SectionDto {
  id: string;
  list_id: string;
  name: string;
  position: string;
  task_count: number;
}

/** Mirrors jin-core/src/dto/list.rs ListDto */
export interface ListDto {
  id: string;
  name: string;
  color: string;
  icon: string;
  position: string;
  parent_id: string | null;
  view: string;
  sort_mode: string;
  workflow_kind: 'checklist' | 'board' | null;
  columns: Array<{ id: string; name: string; position: string; type: 'queue' | 'none' | 'in_progress' | 'done'; color?: string | null }>;
  initial_column_id: string | null;
  is_default: boolean;
  task_count: number;
  sections: SectionDto[];
}

// ── TagDto ─────────────────────────────────────────────────────────────────────

/** Mirrors jin-core/src/dto/tag.rs TagDto */
export interface TagDto {
  slug: string;
  name: string;
  color: string;
  task_count: number;
}

// ── EventDto ───────────────────────────────────────────────────────────────────

export interface EventBacklinkDto {
  source_id: string;
  source_kind: string;
  edge_type: string;
  label: string;
  /** Optional source title supplied by richer provider/fixture projections. */
  source_title?: string;
}

export interface EventOrganizerDto {
  id?: string;
  email?: string;
  displayName?: string;
  self?: boolean;
  [key: string]: unknown;
}

export interface EventAttendeeDto extends EventOrganizerDto {
  organizer?: boolean;
  resource?: boolean;
  optional?: boolean;
  responseStatus?: string;
  comment?: string;
  additionalGuests?: number;
}

export interface EventReminderOverrideDto {
  method: string;
  minutes: number;
  [key: string]: unknown;
}

export interface EventReminderSettingsDto {
  useDefault: boolean;
  overrides?: EventReminderOverrideDto[];
  [key: string]: unknown;
}

export interface ConferenceSolutionKeyDto {
  type?: string;
  [key: string]: unknown;
}

export interface ConferenceSolutionDto {
  key?: ConferenceSolutionKeyDto;
  name?: string;
  iconUri?: string;
  [key: string]: unknown;
}

export interface ConferenceEntryPointDto {
  entryPointType?: string;
  uri?: string;
  label?: string;
  pin?: string;
  accessCode?: string;
  meetingCode?: string;
  passcode?: string;
  password?: string;
  [key: string]: unknown;
}

export interface ConferenceCreateRequestDto {
  requestId?: string;
  conferenceSolutionKey?: ConferenceSolutionKeyDto;
  status?: { statusCode?: string; [key: string]: unknown };
  [key: string]: unknown;
}

export interface PendingConferenceCreateRequestDto {
  requestId: string;
  conferenceSolutionKey: ConferenceSolutionKeyDto;
}

export interface EventConferenceDataDto {
  createRequest?: ConferenceCreateRequestDto;
  pendingCreateRequest?: PendingConferenceCreateRequestDto;
  entryPoints?: ConferenceEntryPointDto[];
  conferenceSolution?: ConferenceSolutionDto;
  conferenceId?: string;
  signature?: string;
  notes?: string;
  [key: string]: unknown;
}

/** Mirrors jin-core/src/dto/event.rs EventDto */
export interface EventDto {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  start: string;
  end: string;
  is_all_day: boolean;
  start_tzid: string | null;
  end_tzid: string | null;
  floating: boolean;
  status: string;
  /** Google status-event type, absent for Jin and ordinary Google events. */
  event_type?: string | null;
  source: string;
  authority: string;
  ical_uid: string | null;
  derived_from: string | null;
  recurrence: string[];
  recurring_event_id: string | null;
  original_start: string | null;
  master_id: string | null;
  recurrence_unexpanded: boolean;
  sequence: number;
  organizer?: EventOrganizerDto | null;
  attendees?: EventAttendeeDto[] | null;
  attendees_omitted?: boolean | null;
  conference_data?: EventConferenceDataDto | null;
  hangout_link?: string | null;
  /** Google Calendar delivery settings; unrelated to task reminder scheduling. */
  reminders?: EventReminderSettingsDto | null;
  created: string;
  updated: string;
  backlinks: EventBacklinkDto[];
  /** Exact provider route; absent for Jin-only events and legacy projections. */
  sync_context?: EventSyncContextDto | null;
}

export interface EventSyncContextDto {
  provider: string;
  account_id: string;
  account_alias: string;
  calendar_id: string;
  calendar_name: string;
  access_role: 'owner' | 'writer' | 'reader' | 'freeBusyReader' | string;
  allowed_conference_solution_types: string[];
  writable: boolean;
  state: string;
}

export interface GoogleCalendarDto {
  account_id: string;
  calendar_id: string;
  name: string;
  primary: boolean;
  access_role: 'owner' | 'writer' | 'reader' | 'freeBusyReader' | string;
  writable: boolean;
  enabled: boolean;
  available: boolean;
  route_generation: number;
  /** Provider-advertised conference types for this exact destination. */
  allowed_conference_solution_types: string[];
}

export interface GoogleAccountDto {
  id: string;
  alias: string;
  principal: string | null;
  state: 'pending' | 'connected' | 'needs_reauth' | 'disconnected' | string;
  auth_generation: number;
  calendars: GoogleCalendarDto[];
}

export interface GoogleOAuthModeStatusDto {
  mode: 'comfort' | 'sovereign';
  publisher_available: boolean;
  owner_configured: boolean;
  owner_complete: boolean;
  mode_locked_by_environment: boolean;
}

export interface QuarantinedSyncOperationDto {
  event_title?: string;
  operation_id: string;
  provider: string;
  operation: 'insert' | 'patch' | 'delete';
  jin_id: string;
  recurrence_key: string;
  account_id: string;
  account_alias: string;
  calendar_id: string;
  calendar_name: string;
  pause_reason: string;
}

export type EventDisplayKind = 'event' | 'time-block';
export type EventReadOnlyReason =
  | 'cancelled'
  | 'recurring_milestone_1'
  | 'unsupported_recurrence'
  | 'external_authority_or_source';

export interface OriginatingTaskRefDto {
  id: string;
  title: string;
  status: string;
}

/** Detail-only policy projection; deliberately absent from EventDto list rows. */
export interface EventDetailCapabilitiesDto {
  display_kind: EventDisplayKind;
  can_edit: boolean;
  can_delete: boolean;
  read_only_reason: EventReadOnlyReason | null;
  recurrence_pattern_supported?: boolean;
  recurrence_scopes?: Array<'this_occurrence' | 'entire_series'>;
  can_return_task_to_flexible: boolean;
  originating_task: OriginatingTaskRefDto | null;
  collaboration?: EventCollaborationCapabilitiesDto;
}

export interface InvitationActionRefDto {
  notification_item_id: string;
  expected_item_version: number;
}

export interface EventInvitationCapabilitiesDto {
  action_ref: InvitationActionRefDto;
  provider_response: string;
  requested_response: string | null;
  state: 'idle' | 'queued' | 'sending' | 'confirmed' | 'failed' | 'obsolete' | string;
  can_respond: boolean;
  recurrence_scopes: InvitationRecurrenceScope[];
  disabled_reason: string | null;
}

export interface EventCollaborationCapabilitiesDto {
  invitation: EventInvitationCapabilitiesDto | null;
  /** A Google edit can affect at least one other human attendee. */
  has_notifiable_guests?: boolean;
  /** The recurring series has another human attendee, when its master is available. */
  series_has_notifiable_guests?: boolean;
  can_edit_schedule: boolean;
  can_append_attendees: boolean;
  can_remove_attendees: boolean;
  can_change_attendee_roles: boolean;
  can_cancel_meeting: boolean;
  can_add_conference: boolean;
  can_remove_conference: boolean;
  allowed_conference_solution_types: string[];
  disabled_reasons: Record<string, string>;
}

export interface EventDetailDto {
  event: EventDto;
  capabilities: EventDetailCapabilitiesDto;
  edit_token: string;
}

export interface EditEventResultDto {
  event: EventDto;
  no_op: boolean;
}

export interface RemoveTimeBlockResultDto {
  event: EventDto;
  originating_task: TaskDto | null;
}

// ── S2: display-timezone range projection + temporal preview ───────────────────
//
// Mirrors jin-core/src/dto/event.rs. Core owns the timezone truth; these types
// exist so no surface re-derives geometry from raw list_events rows.

/** Mirrors jin_core::dto::event::TemporalResolutionKind */
export type TemporalResolutionKind = 'exact' | 'ambiguous_earlier' | 'nonexistent_shifted_forward';

/** Mirrors jin_core::dto::event::TemporalDisabledReason */
export type TemporalDisabledReason =
  | 'ambiguous_wall_time'
  | 'unresolvable_local_time'
  | 'invalid_timezone';

/** Mirrors jin_core::dto::event::CalendarSlotState */
export type CalendarSlotState = 'all_day' | 'floating' | 'anchored';

/** Mirrors jin_core::dto::event::CalendarRangeProjectionInput */
export interface CalendarRangeProjectionInput {
  /** Inclusive first display date, YYYY-MM-DD. */
  from: string;
  /** Inclusive last display date, YYYY-MM-DD. */
  to: string;
}

/** Mirrors jin_core::dto::event::CalendarRangeEntryDto */
export interface CalendarRangeEntryDto {
  event_id: string;
  title: string;
  slot_state: CalendarSlotState;
  start_date: string;
  end_date: string;
  start_display: string;
  end_display: string;
  start_utc: string | null;
  end_utc: string | null;
  continuation_dates: string[];
  elapsed_minutes: number;
  start_tzid: string | null;
  end_tzid: string | null;
  is_all_day: boolean;
  floating: boolean;
  start_resolution: TemporalResolutionKind | null;
  end_resolution: TemporalResolutionKind | null;
  temporal_editable: boolean;
  temporal_disabled_reason: TemporalDisabledReason | null;
}

/** Mirrors jin_core::dto::event::CalendarRangeProjectionDto */
export interface CalendarRangeProjectionDto {
  from: string;
  to: string;
  display_tz: string;
  entries: CalendarRangeEntryDto[];
}

/** Mirrors jin_core::dto::event::EventTemporalPreviewInput */
export interface EventTemporalPreviewInput {
  start: string;
  end: string;
  is_all_day?: boolean;
  floating?: boolean;
  start_tzid?: string | null;
  end_tzid?: string | null;
}

/** Mirrors jin_core::dto::event::TemporalPreviewStatus */
export type TemporalPreviewStatus =
  | 'ok'
  | 'unresolvable_local_time'
  | 'invalid_timezone'
  | 'invalid_value'
  | 'non_positive_duration';

/** Mirrors jin_core::dto::event::TemporalFieldErrorDto */
export interface TemporalFieldErrorDto {
  /** start | end | start_tzid | end_tzid | duration */
  field: string;
  code: TemporalPreviewStatus;
  message: string;
}

/** Mirrors jin_core::dto::event::EventTemporalPreviewDto */
export interface EventTemporalPreviewDto {
  status: TemporalPreviewStatus;
  schedulable: boolean;
  errors: TemporalFieldErrorDto[];
  start_resolution: TemporalResolutionKind | null;
  end_resolution: TemporalResolutionKind | null;
  start_utc: string | null;
  end_utc: string | null;
  start_display: string;
  end_display: string;
  start_tzid: string | null;
  end_tzid: string | null;
  is_all_day: boolean;
  floating: boolean;
  elapsed_minutes: number | null;
  start_note: string | null;
  end_note: string | null;
}

// ── AgendaDto ──────────────────────────────────────────────────────────────────

/**
 * Linked task reference on an agenda event (originating_task).
 * Mirrors jin-core/src/dto/agenda.rs LinkedTaskRef.
 */
export interface LinkedTaskRef {
  id: string;
  title: string;
}

/**
 * Linked note reference on an agenda event (prep_notes).
 * Mirrors jin-core/src/dto/agenda.rs LinkedNoteRef.
 */
export interface LinkedNoteRef {
  id: string;
  title: string;
}

/**
 * A single event in the merged day agenda.
 * Mirrors jin-core/src/dto/agenda.rs AgendaEventDto.
 *
 * LOAD-BEARING for VG-GUI-2 (hero flow):
 *   - originating_task: populated for promoted events (derived-from edge)
 *   - prep_notes: populated for events with prep-for backlinks
 */
export interface AgendaEventDto {
  id: string;
  title: string;
  start: string;
  end: string;
  is_all_day: boolean;
  start_tzid: string | null;
  floating: boolean;
  status: string;
  source: string;
  authority: string;
  ical_uid: string | null;
  derived_from: string | null;
  recurrence_unexpanded: boolean;
  created: string;
  updated: string;
  /** Wall-time in display_tz as "HH:MM", or "all-day". */
  display_start: string;
  /** Resolved Unix seconds for anchored agenda entries; absent otherwise. */
  start_utc?: number | null;
  /** Resolved Unix seconds for anchored agenda entries; absent otherwise. */
  end_utc?: number | null;
  /** The task this event was promoted from, if any. */
  originating_task: LinkedTaskRef | null;
  /** Notes attached to this event via prep-for edges. */
  prep_notes: LinkedNoteRef[];
  sync_context?: EventSyncContextDto | null;
}

/** Mirrors jin-core/src/dto/agenda.rs AgendaDto */
export interface AgendaDto {
  /** Target date as "YYYY-MM-DD" in the display timezone. */
  date: string;
  /** IANA timezone name used for display and filtering. */
  display_tz: string;
  /** All-day events, sorted by date then title. */
  all_day_events: AgendaEventDto[];
  /** Timed and floating events, sorted by UTC start (ascending). */
  timed_events: AgendaEventDto[];
}

/** Compact, untimed task representation for the connected Today projection. */
export interface AgendaTaskDto {
  id: string;
  title: string;
  status: string;
  priority: string;
  due: string | null;
  list: string;
  position: string;
  parent: string | null;
  agenda_bucket: string | null;
}

/** A core-resolved live-focus reference into `TodayProjectionDto.agenda`. */
export interface TodayFocusEventDto {
  event_id: string;
  start_utc: number;
  end_utc: number;
  minutes: number;
}

/** The authoritative aggregate used by the Today desk. */
export interface TodayProjectionDto {
  agenda: AgendaDto;
  current_date: string;
  is_current_date: boolean;
  attention_tasks: AgendaTaskDto[];
  due_tasks: AgendaTaskDto[];
  flexible_tasks: AgendaTaskDto[];
  active_events: TodayFocusEventDto[];
  next_event: TodayFocusEventDto | null;
  generated_at_utc: string;
}

// ── Auth / Sync / Export / Config DTOs ────────────────────────────────────────

/** Mirrors jin-gui/src-tauri/src/commands/auth.rs AuthStatusDto */
export interface AuthStatusDto {
  state: 'connected' | 'disconnected' | 'needs_reauth';
  account: string | null;
  expires_at: number | null;
  backend: string;
}

/** Mirrors jin-core/src/ops/sync.rs SyncSummary */
export interface SyncSummary {
  status: string;
  pulled: number;
  pushed: number;
  resolved: number;
  conflicts: number;
  audit_log_path: string | null;
  errors: string[];
}

/** Shared native calendar-refresh lifecycle state. It never contains provider or account details. */
export interface CalendarSyncActivityDto {
  running: boolean;
  revision: number;
  kind: 'inbound' | 'manual' | 'discovery' | null;
}

/** Mirrors jin-gui/src-tauri/src/commands/export.rs ExportResultDto */
export interface ExportResultDto {
  dest: string;
  file_count: number;
  included_audit: boolean;
  files: string[];
  verified: boolean;
}

/** A local inspection of canonical files. It says nothing about provider upload state. */
export interface WorkspaceConflictDto {
  kind: string;
  id: string;
  paths: string[];
}

export interface WorkspaceStatusDto {
  status: 'ready' | 'attention';
  portable: boolean;
  root_path: string;
  recovery_path: string;
  checked_at: string;
  canonical_file_count: number;
  conflicts: WorkspaceConflictDto[];
  message: string | null;
}

export type DatabaseStoreId = 'index' | 'notificationCenter' | 'reminderState' | 'syncState';
export type DatabaseCheckState = 'notChecked' | 'ok' | 'attention' | 'unavailable';
export type DatabaseRepairKind = 'none' | 'rebuildIndex' | 'repairNotificationCenter';

export interface DatabaseBytesDto {
  main: number;
  wal: number;
  shm: number;
  total: number;
}

export interface DatabaseCheckDto {
  state: DatabaseCheckState;
  checkedAt: string | null;
  integrityIssueCount: number | null;
  foreignKeyIssueCount: number | null;
  message: string | null;
}

export interface DatabaseStatisticDto {
  id: string;
  value: number;
}

export interface DatabaseRepairAvailabilityDto {
  kind: DatabaseRepairKind;
  canPrepareRepair: boolean;
  reason: string | null;
  duplicateDiagnostics: number;
  confirmationId: string | null;
  pendingRecovery?: boolean;
  queuedResponseCount?: number;
  recurrence?: {
    state: 'none' | 'returned' | 'unavailable';
    repairedAt?: string | null;
    detectedAt?: string | null;
  };
}

export interface NotificationCenterRepairResultDto {
  repaired: boolean;
  duplicateDiagnosticsRemoved: number;
  /** Sanitized recovery label, never a filesystem path. */
  backupLocation: string | null;
  backupCreatedAt: string | null;
  validation: {
    integrityOk: boolean;
    foreignKeyViolations: number;
  };
  queuedResponsesPreserved?: number;
  recurrenceReceiptRecorded?: boolean;
}

export interface PortableMigrationPreviewDto {
  sourceMode: 'legacy' | 'portable';
  canPrepareMigration: boolean;
  reason: string | null;
  canonical: Record<'notes' | 'tasks' | 'events' | 'lists' | 'tags' | 'collections' | 'attachments' | 'files', number>;
  excludedOperational: string[];
  sourcePreserved: boolean;
  credentialsNeedReconnect: boolean;
  externalSyncPauseRequired: boolean;
  confirmationId: string | null;
  /** Sanitized label only, never a filesystem path. */
  destinationLabel: string;
}

export interface PortableMigrationResultDto {
  migrated: boolean;
  restartRequired: boolean;
  canonicalFiles: number;
  credentialsNeedReconnect: boolean;
  completedAt: string;
}

export interface DatabaseIndexRebuildResultDto {
  rebuilt: boolean;
  backupCreated: boolean;
  completedAt: string;
}

export interface DatabaseStoreHealthDto {
  id: DatabaseStoreId;
  label: string;
  layer: 'derived' | 'operational';
  runtimeScope: 'local' | 'workspace';
  presence: 'present' | 'missing' | 'unavailable';
  bytes: DatabaseBytesDto;
  check: DatabaseCheckDto;
  statistics: DatabaseStatisticDto[];
  repair: DatabaseRepairAvailabilityDto;
}

export interface DatabaseHealthReportDto {
  scannedAt: string;
  storageMode: 'legacy' | 'portable';
  stores: DatabaseStoreHealthDto[];
}

/** Mirrors jin-gui/src-tauri/src/commands/export.rs AppConfigDto */
export interface AppConfigDto {
  root_path: string;
  display_tz: string;
  comparison_tzs: string[];
  calendar_id: string | null;
  schema_version: number;
}

// ── Notification Center DTOs ─────────────────────────────────────────────────────

/** Mirrors jin-core/src/notification_center.rs closed enums. */
export type NotificationItemStatus =
  | 'active'
  | 'action_pending'
  | 'acted'
  | 'superseded'
  | 'dismissed'
  | 'obsolete';

export type NotificationAction = 'allow' | 'maybe' | 'refuse' | 'complete_task';

export type NotificationActionState =
  | 'preparing'
  | 'queued'
  | 'sending'
  | 'succeeded'
  | 'failed_retryable'
  | 'failed_terminal'
  | 'superseded'
  | 'obsolete';

export type NativeDeliveryState =
  | 'not_requested'
  | 'pending'
  | 'submitted'
  | 'failed'
  | 'suppressed';

export type NotificationResolutionOrigin = 'jin' | 'external';
export type NotificationSourceKind = 'calendar_invitation' | 'task_reminder';
export type InvitationRecurrenceScope = 'this_occurrence' | 'entire_series';
export type NotificationFilter =
  | 'all'
  | 'invitations'
  | 'reminders'
  | 'unread'
  | 'deferred'
  | 'history';

export type InvitationRecurrenceIdentity =
  | { type: 'single' }
  | { type: 'series_master'; master_google_event_id: string }
  | {
      type: 'instance';
      instance_google_event_id: string;
      recurring_event_id: string;
      original_start: string;
      original_start_tzid?: string;
    };

export interface NotificationCapabilitiesDto {
  can_mark_read: boolean;
  can_defer: boolean;
  can_dismiss: boolean;
  can_respond: boolean;
  can_complete_task: boolean;
  can_open_source: boolean;
  recurrence_scopes: InvitationRecurrenceScope[];
  disabled_reason: string | null;
}

export interface NotificationActionErrorDto {
  code: string;
  message: string;
  retryable: boolean;
}

interface NotificationItemCommonDto {
  id: string;
  source_key: string;
  source_revision: string;
  status: NotificationItemStatus;
  version: number;
  read_at: string | null;
  visible_after: string | null;
  created_at: string;
  updated_at: string;
  requested_action: NotificationAction | null;
  action_state: NotificationActionState | null;
  action_error: NotificationActionErrorDto | null;
  native_state: NativeDeliveryState;
  resolution_origin: NotificationResolutionOrigin | null;
  source_reason: string | null;
}

export interface CalendarInvitationNotificationDto extends NotificationItemCommonDto {
  kind: 'calendar_invitation';
  schema_version: number;
  account_id: string;
  account_alias: string;
  calendar_id: string;
  calendar_name: string;
  canonical_event_id: string;
  google_event_id: string;
  recurrence: InvitationRecurrenceIdentity;
  title: string;
  organizer_name: string | null;
  organizer_email: string | null;
  start: string;
  end: string;
  /** Omitted by core for all-day, floating, and legacy payloads. */
  start_utc?: string | null;
  /** Omitted by core for all-day, floating, and legacy payloads. */
  end_utc?: string | null;
  all_day: boolean;
  timezone: string | null;
  location: string | null;
  self_email: string;
  provider_response_status: string;
  etag: string;
  provider_subject: string;
  auth_generation: number;
  route_generation: number;
  capabilities: NotificationCapabilitiesDto;
}

export interface TaskReminderNotificationDto extends NotificationItemCommonDto {
  kind: 'task_reminder';
  schema_version: number;
  occurrence_key: string;
  task_id: string;
  title: string;
  scheduled_at: string;
  list_name: string | null;
  project_name: string | null;
  task_edit_token: string | null;
  capabilities: NotificationCapabilitiesDto;
}

export type NotificationItemDto =
  | CalendarInvitationNotificationDto
  | TaskReminderNotificationDto;

export interface NotificationListRequestDto {
  filter: NotificationFilter;
  include_deferred: boolean;
  include_terminal: boolean;
  cursor: string | null;
  limit: number | null;
}

export interface NotificationCenterPageDto {
  items: NotificationItemDto[];
  next_cursor: string | null;
  snapshot_watermark: string;
  partial_errors: NotificationSourceErrorDto[];
}

export interface NotificationSourceErrorDto {
  source_kind: NotificationSourceKind;
  source_key: string;
  code: string;
  message: string;
  updated_at: string;
}

export interface NotificationCenterSummaryDto {
  visible_unread: number;
  visible_total: number;
  pending: number;
  errors: number;
  partial_error_count: number;
}

export interface NotificationCommandErrorDto {
  code: string;
  message: string;
  retryable: boolean;
  item: NotificationItemDto | null;
}

export type NotificationPermission =
  | 'granted' | 'denied' | 'prompt' | 'restricted'
  | 'not_applicable' | 'unavailable' | 'unknown';

export interface NotificationStatusDto {
  platform: string;
  permission: NotificationPermission;
  reason: string;
  can_request: boolean;
  can_open_settings: boolean;
  settings_scope: string;
}

export interface TestNotificationResultDto {
  submitted: boolean;
  message: string;
}

/** Mirrors jin-gui/src-tauri/src/commands/capture.rs CaptureResultDto */
export interface CaptureResultDto {
  kind: 'note' | 'task';
  id: string;
  data: NoteDto | TaskDto;
}

export interface CaptureReviewItemDto {
  kind: 'note' | 'task';
  id: string;
  title: string;
  created: string;
  return_on: string | null;
  state: 'pending' | 'deferred' | 'processed';
}

export type FirstRunStepDto = 'welcome' | 'storage' | 'functions' | 'settings' | 'review';

export interface FirstRunStateDto {
  schema_version: number;
  status: 'in_progress' | 'completed';
  step: FirstRunStepDto;
  selected_root: string | null;
  storage_mode?: 'create' | 'create_prepared' | 'unspecified';
}

export type LaunchStateDto =
  | { mode: 'ready'; root: string }
  | { mode: 'first_run'; state: FirstRunStateDto; suggested_root: string }
  | { mode: 'root_unavailable'; root: string; reason: string; env_locked: boolean };

/** Mirrors jin-gui/src-tauri/src/commands/attach.rs LinkResultDto */
export interface LinkResultDto {
  edge_type: string;
  source_id: string;
  target_id: string;
}
