/*
 * Deterministic Tauri bridge fixture for Playwright MCP.
 *
 * This is a classic browser init script: it has no imports/exports and runs
 * before the application bundle. It installs only for Jin's local Vite
 * origin, never replaces a native Tauri bridge, and upgrades an older
 * deterministic bridge injected by an existing browser context.
 */
;(function installJinTauriFixture() {
  'use strict';

  if (window.location.origin !== 'http://127.0.0.1:1420') return;
  if (window.__TAURI_INTERNALS__) {
    var existingInvoke = window.__TAURI_INTERNALS__.invoke;
    var isOlderDeterministicFixture = typeof existingInvoke === 'function'
      && String(existingInvoke).includes('Unsupported Jin fixture command');
    if (!isOlderDeterministicFixture) return;
  }

  var NOW = '2026-07-01T10:00:00Z';
  // `jin.fixture.calendarSyncActivity` can be `inbound`, `manual`, or
  // `discovery` for deterministic busy-state visual QA. It contains no
  // account or provider data, matching the native command contract.
  function calendarSyncActivity() {
    var kind = fixtureStorageGet('jin.fixture.calendarSyncActivity');
    var running = kind === 'inbound' || kind === 'manual' || kind === 'discovery';
    return { running: running, revision: running ? 1 : 0, kind: running ? kind : null };
  }
  var FIXTURE_IMAGE_HASH = 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
  var FIXTURE_IMAGE_BYTES = [137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,6,0,0,0,31,21,196,137,0,0,0,13,73,68,65,84,8,215,99,248,207,192,240,31,0,5,0,1,255,137,153,61,29,0,0,0,0,73,69,78,68,174,66,96,130];
  // Set localStorage.jin.fixture.firstRun = 'true' and reload to exercise the
  // deterministic onboarding path. complete_first_run clears the flag, which
  // emulates the native restart into a ready root on the next reload.
  // Optional deterministic controls: jin.fixture.firstRunPicker = 'cancel'
  // leaves selection unchanged; jin.fixture.firstRunPicker = 'error' rejects
  // selection; jin.fixture.rootUnavailable = 'true' opens replacement recovery.
  function fixtureStorageGet(key) {
    try { return window.localStorage && window.localStorage.getItem(key); } catch (_) { return null; }
  }
  // Opt in to native-invoke simulation for opener QA without changing normal
  // browser layout tests, which intentionally keep isTauri() false.
  if (fixtureStorageGet('jin.fixture.simulateTauri') === 'true') window.isTauri = true;
  function fixtureStorageSet(key, value) {
    try { if (window.localStorage) window.localStorage.setItem(key, value); } catch (_) { /* fixture still works without storage */ }
  }
  function fixtureStorageRemove(key) {
    try { if (window.localStorage) window.localStorage.removeItem(key); } catch (_) { /* fixture still works without storage */ }
  }
  var JIN_PALETTE = ['accent', 'sky', 'danger', 'warning', 'success', 'purple', 'pink', 'orange'];
  function normalizeJinColor(value) {
    var raw = String(value || '').trim();
    var token = raw.toLowerCase();
    if (JIN_PALETTE.indexOf(token) !== -1) return token;
    var hex = raw.charAt(0) === '#' ? raw.slice(1) : '';
    if (!/^[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(hex)) throw new Error('Color must be a Jin palette token or a 3 or 6 digit HEX value');
    if (hex.length === 3) hex = hex.split('').map(function expand(character) { return character + character; }).join('');
    return '#' + hex.toUpperCase();
  }
  function noteExcerpt(body) {
    var collapsed = String(body).split(/\p{White_Space}+/u).filter(Boolean).join(' ');
    return Array.from(collapsed).slice(0, 200).join('');
  }
  function firstRunEnabled() { return fixtureStorageGet('jin.fixture.firstRun') === 'true'; }
  function activeRoot() { return fixtureStorageGet('jin.fixture.activeRoot') || '/Users/fixture/Jin shared folder'; }
  function firstRunState() {
    try {
      var saved = JSON.parse(fixtureStorageGet('jin.fixture.firstRunState') || 'null');
      if (saved && saved.status === 'in_progress') return saved;
    } catch (_) { /* use deterministic default */ }
    return { schema_version: 1, status: 'in_progress', step: 'welcome', selected_root: null };
  }
  function saveFirstRunState(state) { fixtureStorageSet('jin.fixture.firstRunState', JSON.stringify(state)); }
  // Workspace controls deliberately model Jin's view of the local folder. The
  // fixture does not claim to know whether a third-party provider has uploaded
  // anything. Set jin.fixture.workspaceScenario to `attention`, `error`, or
  // `stale` before loading the page to exercise owner-facing recovery states.
  function workspaceStatus() {
    var scenario = fixtureStorageGet('jin.fixture.workspaceScenario') || 'ready';
    if (scenario === 'error') {
      throw { code: 1, kind: 'other', message: 'Jin could not read the workspace. Check the folder permissions and try again.', retriable: true };
    }
    var attention = scenario === 'attention';
    return {
      status: attention ? 'attention' : 'ready',
      portable: true,
      root_path: activeRoot(),
      recovery_path: '/Users/fixture/Library/Application Support/Jin/history',
      checked_at: scenario === 'stale' ? '2026-06-29T10:00:00Z' : '2026-07-01T10:00:00Z',
      canonical_file_count: attention ? 16 : 14,
      conflicts: attention ? [{ kind: 'note', id: '01JINFIXTURECONFLICT', paths: ['notes/Travel plans.md', 'notes/Travel plans (conflicted copy).md'] }] : [],
      message: attention ? 'Jin found two files with the same identity. Both versions are preserved. Review the listed files in your workspace, then check again.' : null
    };
  }
  // Database health fixtures keep all data synthetic. Set
  // jin.fixture.databaseHealthScenario to healthy, damaged, index, unsupported, disabled, repaired,
  // reintroduced, blocked, migration-ready, migration-blocked, migration-fail, or error
  // to exercise the Settings recovery UI without touching a vault.
  function databaseHealth(deep) {
    var scenario = fixtureStorageGet('jin.fixture.databaseHealthScenario') || 'healthy';
    if (scenario === 'error') {
      throw { code: 1, kind: 'other', message: 'Fixture database inventory is unavailable.', retriable: true };
    }
    var notificationAlreadyRepaired = fixtureStorageGet('jin.fixture.databaseHealthRepaired') === 'true';
    var notificationDamaged = deep && (scenario === 'damaged' || scenario === 'reintroduced' || scenario === 'blocked') && !notificationAlreadyRepaired;
    var indexDamaged = deep && scenario === 'index' && fixtureStorageGet('jin.fixture.databaseHealthRepaired') !== 'true';
    var unsupported = deep && scenario === 'unsupported';
    var disabled = scenario === 'disabled';
    var repaired = scenario === 'repaired';
    var checkedAt = deep ? '2026-07-01T10:05:00Z' : null;
    return {
      scannedAt: deep ? '2026-07-01T10:05:00Z' : '2026-07-01T10:00:00Z',
      storageMode: (disabled || scenario === 'damaged' || scenario === 'reintroduced' || scenario === 'blocked' || scenario === 'index' || scenario === 'unsupported' || scenario.indexOf('migration-') === 0) ? 'legacy' : 'portable',
      stores: [
        {
          id: 'index', label: 'Search index', layer: 'derived', runtimeScope: 'local', presence: 'present',
          bytes: { main: 2097152, wal: 65536, shm: 32768, total: 2195456 },
          check: { state: indexDamaged ? 'attention' : (deep ? 'ok' : 'notChecked'), checkedAt: checkedAt, integrityIssueCount: deep ? (indexDamaged ? 1 : 0) : null, foreignKeyIssueCount: deep ? 0 : null, message: null },
          statistics: [{ id: 'pageCount', value: 512 }, { id: 'pageSizeBytes', value: 4096 }, { id: 'notes', value: 14 }, { id: 'tasks', value: 8 }, { id: 'events', value: 3 }],
          repair: { kind: indexDamaged ? 'rebuildIndex' : 'none', canPrepareRepair: indexDamaged, reason: null, duplicateDiagnostics: 0, confirmationId: null, pendingRecovery: false, queuedResponseCount: 0, recurrence: { state: 'none' } }
        },
        {
          id: 'notificationCenter', label: 'Notification center', layer: 'operational', runtimeScope: 'local', presence: 'present',
          bytes: { main: 262144, wal: 0, shm: 0, total: 262144 },
          check: { state: (notificationDamaged || unsupported) ? 'attention' : (deep ? 'ok' : 'notChecked'), checkedAt: checkedAt, integrityIssueCount: deep ? ((notificationDamaged || unsupported) ? 1 : 0) : null, foreignKeyIssueCount: deep ? 0 : null, message: unsupported ? 'SELECT private_path FROM sqlite_schema' : null },
          statistics: notificationDamaged ? (scenario === 'reintroduced' ? [{ id: 'pendingNotificationActions', value: 1 }] : []) : [{ id: 'activeNotifications', value: 2 }, { id: 'pendingNotificationActions', value: scenario === 'reintroduced' ? 1 : 0 }],
          repair: { kind: notificationDamaged ? 'repairNotificationCenter' : 'none', canPrepareRepair: notificationDamaged && scenario !== 'blocked', reason: unsupported || scenario === 'blocked' ? '/private/vault is locked' : null, duplicateDiagnostics: notificationDamaged ? 2 : 0, confirmationId: notificationDamaged && scenario !== 'blocked' ? 'fixture-notification-repair' : null, pendingRecovery: scenario === 'reintroduced' && !notificationAlreadyRepaired, queuedResponseCount: scenario === 'reintroduced' && !notificationAlreadyRepaired ? 1 : 0, recurrence: (scenario === 'reintroduced' && !notificationAlreadyRepaired) || scenario === 'blocked' ? { state: 'returned', repairedAt: '2026-07-01T09:00:00Z', detectedAt: '2026-07-01T10:05:00Z' } : { state: 'none' } }
        },
        {
          id: 'reminderState', label: 'Reminder state', layer: 'operational', runtimeScope: 'local', presence: disabled ? 'unavailable' : 'present',
          bytes: { main: disabled ? 0 : 131072, wal: 0, shm: 0, total: disabled ? 0 : 131072 },
          check: { state: disabled ? 'unavailable' : (deep ? 'ok' : 'notChecked'), checkedAt: disabled ? null : checkedAt, integrityIssueCount: null, foreignKeyIssueCount: null, message: null },
          statistics: disabled ? [] : [{ id: 'scheduledReminders', value: 4 }],
          repair: { kind: 'none', canPrepareRepair: false, reason: null, duplicateDiagnostics: 0, confirmationId: null, pendingRecovery: false, queuedResponseCount: 0, recurrence: { state: 'none' } }
        },
        {
          id: 'syncState', label: 'Calendar sync state', layer: 'operational', runtimeScope: 'workspace', presence: scenario === 'reintroduced' ? 'present' : 'missing',
          bytes: { main: scenario === 'reintroduced' ? 32768 : 0, wal: 0, shm: 0, total: scenario === 'reintroduced' ? 32768 : 0 },
          check: { state: scenario === 'reintroduced' && deep ? 'ok' : 'notChecked', checkedAt: scenario === 'reintroduced' ? checkedAt : null, integrityIssueCount: null, foreignKeyIssueCount: null, message: null },
          statistics: scenario === 'reintroduced' ? [{ id: 'pendingCalendarOperations', value: 1 }] : [], repair: { kind: 'none', canPrepareRepair: false, reason: null, duplicateDiagnostics: 0, confirmationId: null, pendingRecovery: false, queuedResponseCount: 0, recurrence: { state: 'none' } }
        }
      ]
    };
  }
  var lists = [
    { id: 'inbox', name: 'Inbox', color: 'accent', icon: 'inbox', position: 'V', parent_id: null, view: 'list', sort_mode: 'manual', workflow_kind: 'checklist', columns: [], initial_column_id: null, is_default: true, task_count: 4, sections: [] },
    { id: 'work', name: 'Work', color: 'blue', icon: 'briefcase', position: 'W', parent_id: null, view: 'list', sort_mode: 'manual', workflow_kind: null, columns: [], initial_column_id: null, is_default: false, task_count: 3, sections: [
      { id: 's1', list_id: 'work', name: 'Todo', position: 'V', task_count: 2 },
      { id: 's2', list_id: 'work', name: 'In Progress', position: 'W', task_count: 1 }
    ] },
    { id: 'home', name: 'Home', color: 'green', icon: 'house', position: 'X', parent_id: null, view: 'list', sort_mode: 'manual', workflow_kind: 'checklist', columns: [], initial_column_id: null, is_default: false, task_count: 2, sections: [] },
    { id: 'project', name: 'Project', color: 'purple', icon: 'layout-grid', position: 'Y', parent_id: null, view: 'board', sort_mode: 'manual', workflow_kind: 'board', columns: [
      { id: 'project-queue', name: 'Queue', position: 'V', type: 'queue' },
      { id: 'project-backlog', name: 'Backlog', position: 'Vb', type: 'none' },
      { id: 'project-progress', name: 'In Progress', position: 'W', type: 'in_progress' },
      { id: 'project-review', name: 'Review', position: 'X', type: 'none' },
      { id: 'project-done', name: 'Done', position: 'Y', type: 'done' }
    ], initial_column_id: 'project-queue', is_default: false, task_count: 3, sections: [] }
  ];
  var nextSectionSequence = 3;
  var tags = [
    { slug: 'email', name: 'email', color: 'blue', task_count: 2 },
    { slug: 'urgent', name: 'urgent', color: 'red', task_count: 1 }
  ];
  var taskBase = { status: 'todo', priority: 'none', due: null, list: 'inbox', board_column_id: null, completed_at: null, deleted_at: null, created: NOW, updated: NOW, backlinks: [], body: '', section_id: null, parent: null, tags: [], position: 'V', reminders: [], agenda_bucket: null, capture_review: null };
  function task(fields) { return Object.assign({}, taskBase, fields); }
  var tasks = [
    task({ id: 't1', title: 'Reply to the design review email with the complete workspace rationale', body: 'Document the continuous workspace rationale and verify the interaction details.', list: 'work', section_id: 's1', priority: 'high', due: '2026-08-19', tags: ['email', 'urgent'], position: 'V' }),
    task({ id: 't2', title: 'Draft Q3 planning doc', list: 'work', section_id: 's1', priority: 'medium', due: '2026-08-20T14:00:00Z', tags: ['email'], position: 'W', agenda_bucket: 'flexible' }),
    task({ id: 't3', title: 'Prepare stakeholder notes', list: 'work', section_id: 's2', status: 'doing', priority: 'low', position: 'X' }),
    task({ id: 't4', title: 'Water the plants', list: 'home', priority: 'low', position: 'Y' }),
    task({ id: 't5', title: 'Renew library books', list: 'home', status: 'done', completed_at: NOW, position: 'Z' }),
    task({ id: 't6', title: 'Book dentist appointment', list: 'inbox', position: 'a0', agenda_bucket: 'flexible' }),
    task({ id: 't7', title: 'Sketch the release plan', list: 'project', board_column_id: 'project-queue', position: 'V' }),
    task({ id: 't8', title: 'Review interaction details', list: 'project', board_column_id: 'project-review', status: 'doing', position: 'W' }),
    task({ id: 't9', title: 'Approve navigation flow', list: 'project', board_column_id: 'project-done', status: 'done', completed_at: NOW, position: 'X' })
  ];
  var nextTaskSequence = 10;
  var folders = [
    { path: 'Field Notes', name: 'Field Notes', note_count: 2 },
    { path: 'Field Notes/Water', name: 'Water', note_count: 0 },
    { path: 'Studio', name: 'Studio', note_count: 2 },
    { path: 'Empty', name: 'Empty', note_count: 0 }
  ];
  var noteBase = { status: 'active', created: NOW, updated: NOW, deleted_at: null, links: [], backlinks: [], revision: 1, body_markdown: '', capture_review: null };
  var notes = [
    Object.assign({}, noteBase, { id: 'n1', title: 'A current moving through glass', tags: ['jin', 'visual'], excerpt: 'Liquid depth, brush restraint, and a bright flash of betta red.', folder_path: 'Field Notes' }),
    Object.assign({}, noteBase, { id: 'n2', title: 'Margins with their own tide', tags: ['layout'], excerpt: 'The page breathes differently when every edge refuses symmetry.', folder_path: 'Field Notes' }),
    Object.assign({}, noteBase, { id: 'n3', title: 'Nanquim studies', tags: ['ink'], excerpt: 'Dry brush, pooled pigment, rice paper, one decisive seal.', folder_path: 'Studio' }),
    Object.assign({}, noteBase, { id: 'n4', title: 'Small rituals', tags: [], excerpt: 'A quiet list of details worth returning to.', folder_path: 'Studio' })
  ];
  var nextNoteSequence = 5;
  var createdNoteIds = {};
  var linkedCreationOperations = {};
  var captureReviewOperations = {};
  var collections = [];
  var eventBase = { description: null, location: null, is_all_day: false, start_tzid: 'UTC', end_tzid: 'UTC', floating: false, status: 'confirmed', source: 'jin', authority: 'jin', ical_uid: null, derived_from: null, recurrence: [], recurring_event_id: null, original_start: null, master_id: null, recurrence_unexpanded: false, sequence: 0, organizer: null, attendees: null, attendees_omitted: null, conference_data: null, hangout_link: null, reminders: null, created: NOW, updated: NOW, backlinks: [], sync_context: null };
  function event(fields) {
    var item = Object.assign({}, eventBase, fields);
    item.recurrence = (item.recurrence || []).slice();
    item.backlinks = (item.backlinks || []).map(function cloneBacklink(link) { return Object.assign({}, link); });
    return item;
  }
  function eventIsMutable(item) {
    return item.status !== 'cancelled' && item.source === 'jin' && item.authority === 'jin' &&
      item.recurrence.length === 0 && item.recurring_event_id === null &&
      item.original_start === null && item.master_id === null && !item.recurrence_unexpanded;
  }
  function routedEventIsMutable(item) {
    return item.status !== 'cancelled' && Boolean(item.sync_context && item.sync_context.writable);
  }
  function requireValidEventInput(input) {
    if (!String(input.title || '').trim()) throw new Error('event title is required');
    if (!input.start || !input.end || String(input.end) <= String(input.start)) {
      throw new Error('event end must be after start');
    }
  }
  var googleAccounts = [
    {
      id: 'acct-personal', alias: 'Personal', principal: 'personal@example.com', state: 'connected', auth_generation: 2,
      calendars: [
        { account_id: 'acct-personal', calendar_id: 'personal-primary', name: 'Personal', primary: true, access_role: 'owner', writable: true, enabled: true, available: true, allowed_conference_solution_types: ['hangoutsMeet'], route_generation: 3 },
        { account_id: 'acct-personal', calendar_id: 'family-shared', name: 'Family', primary: false, access_role: 'reader', writable: false, enabled: true, available: true, allowed_conference_solution_types: [], route_generation: 1 }
      ]
    },
    {
      id: 'acct-work', alias: 'Work', principal: 'work@example.com', state: 'connected', auth_generation: 4,
      calendars: [
        { account_id: 'acct-work', calendar_id: 'work-primary', name: 'Team Calendar', primary: true, access_role: 'writer', writable: true, enabled: true, available: true, allowed_conference_solution_types: ['hangoutsMeet'], route_generation: 5 },
        { account_id: 'acct-work', calendar_id: 'focus-room', name: 'Focus Room', primary: false, access_role: 'owner', writable: true, enabled: false, available: true, allowed_conference_solution_types: ['hangoutsMeet'], route_generation: 2 }
      ]
    }
  ];
  var googleClientReady = true;
  var googleOAuthMode = { mode: 'comfort', publisher_available: true, owner_configured: false, owner_complete: false, mode_locked_by_environment: false };
  // Deterministic connection-flow fixtures for browser QA. Set
  // localStorage.jin.fixture.googleScenario before reload to one of
  // `fresh-unconfigured`, `import-cancel`, `import-invalid`, or
  // `private-comfort`.
  function googleScenario() {
    var scenario = fixtureStorageGet('jin.fixture.googleScenario');
    if (scenario && scenario !== 'fresh-unconfigured' && scenario !== 'import-cancel' && scenario !== 'import-invalid' && scenario !== 'private-comfort') {
      throw new Error('Unsupported Jin Google scenario: ' + scenario);
    }
    return scenario;
  }
  if (googleScenario()) googleClientReady = false;
  if (googleScenario() === 'import-cancel' || googleScenario() === 'import-invalid') {
    googleOAuthMode.mode = 'sovereign';
  }
  if (googleScenario() === 'private-comfort') {
    googleOAuthMode.publisher_available = false;
  }
  if (googleScenario() === 'fresh-unconfigured') {
    googleAccounts = [];
    googleClientReady = false;
    googleOAuthMode.mode = 'sovereign';
  }
  function syncContext(accountId, calendarId, state) {
    var account = googleAccounts.find(function findAccount(item) { return item.id === accountId; });
    var calendar = account && account.calendars.find(function findCalendar(item) { return item.calendar_id === calendarId; });
    if (!account || !calendar) return null;
    return {
      provider: 'google', account_id: account.id, account_alias: account.alias,
      calendar_id: calendar.calendar_id, calendar_name: calendar.name,
      access_role: calendar.access_role,
      writable: account.state === 'connected' && calendar.writable && calendar.enabled && calendar.available,
      state: state || 'synced'
    };
  }
  function refreshSyncContexts() {
    events.forEach(function refreshEventContext(item) {
      if (!item.sync_context) return;
      item.sync_context = syncContext(item.sync_context.account_id, item.sync_context.calendar_id, item.sync_context.state);
    });
  }
  var events = [
    event({ id: 'e1', title: 'Sprint Planning', start: '2026-08-20T09:00:00', end: '2026-08-20T10:30:00', location: 'Conference Room A', description: 'Review sprint goals and assign tasks for the upcoming sprint' }),
    event({ id: 'e2', title: 'Team Standup', start: '2026-08-20T10:00:00', end: '2026-08-20T10:15:00' }),
    event({ id: 'e3', title: 'Q3 Review', start: '2026-08-20', end: '2026-08-21', is_all_day: true }),
    event({ id: 'e4', title: 'Design Critique', start: '2026-08-21T14:00:00', end: '2026-08-21T15:00:00', description: 'Review the new component library with the design team' }),
    event({ id: 'e5', title: 'Retrospective', start: '2026-08-22T15:00:00', end: '2026-08-22T16:00:00' }),
    event({ id: 'e6', title: 'Company All-Hands', start: '2026-08-25', end: '2026-08-27', is_all_day: true }),
    event({ id: 'e7', title: 'Imported recurring instance', start: '2026-09-10T09:00:00', end: '2026-09-10T10:00:00', source: 'google', authority: 'google', recurring_event_id: 'google-master-1', original_start: '2026-09-10T09:00:00', reminders: { useDefault: true }, sync_context: syncContext('acct-personal', 'personal-primary') }),
    event({
      id: 'e8', title: 'Partner review', start: '2026-08-20T11:00:00', end: '2026-08-20T12:00:00',
      source: 'google', authority: 'google', sync_context: syncContext('acct-work', 'work-primary'),
      organizer: { email: 'host@partner.example', displayName: 'Morgan Chen', self: false, providerOnly: '<img src=x onerror=alert(1)>' },
      attendees: [
        { email: 'alex@example.com', displayName: 'Alex Rivera', responseStatus: 'accepted' },
        { email: 'sam@example.com', displayName: 'Sam Oliveira', responseStatus: 'tentative', optional: true },
        { email: 'lee@example.com', displayName: 'Lee Taylor', responseStatus: 'declined' }
      ],
      attendees_omitted: true,
      hangout_link: 'https://meet.google.com/abc-defg-hij',
      conference_data: {
        conferenceSolution: { key: { type: 'hangoutsMeet', providerOnly: 'hidden' }, name: 'Google Meet', providerOnly: 'hidden' },
        conferenceId: 'abc-defg-hij',
        entryPoints: [
          { entryPointType: 'video', uri: 'https://meet.google.com/abc-defg-hij', label: 'meet.google.com/abc-defg-hij', providerOnly: 'hidden' },
          { entryPointType: 'phone', uri: 'tel:+15550199', label: '+1 555 0199', pin: '246810' },
          { entryPointType: 'video', uri: 'javascript:alert(1)', label: 'Unsafe provider URL' }
        ],
        notes: 'Use the lobby and wait for the host to admit you.',
        providerOnly: '<script>alert(1)</script>'
      },
      reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }, { method: 'email', minutes: 60 }] }
    }),
    event({ id: 'e9', title: 'Prepare stakeholder notes', start: '2026-08-20T12:15:00', end: '2026-08-20T13:00:00', derived_from: 't3' }),
    event({ id: 'e10', title: 'Airport pickup', start: '2026-08-20T02:00:00', end: '2026-08-20T03:00:00' }),
    event({ id: 'e11', title: 'Call São Paulo', start: '2026-08-20T22:45:00', end: '2026-08-20T23:15:00' }),
    event({ id: 'e12', title: 'Google focus interview', start: '2026-08-20T16:00:00', end: '2026-08-20T16:45:00', source: 'google', authority: 'google', reminders: { useDefault: false }, sync_context: syncContext('acct-personal', 'family-shared') })
  ];
  // Scenario-only records exercise the Month overflow control without changing
  // the normal event list or the Today projection. They are deliberately
  // artificial, stable, and returned only by calendar_range_projection.
  var denseCalendarEvents = [
    event({ id: 'fixture-dense-calendar-all-day-1', title: 'Dense all-day review', start: '2026-08-20', end: '2026-08-21', is_all_day: true }),
    event({ id: 'fixture-dense-calendar-all-day-2', title: 'Dense all-day handoff', start: '2026-08-20', end: '2026-08-21', is_all_day: true }),
    event({ id: 'fixture-dense-calendar-01', title: 'Dense planning block', start: '2026-08-20T07:00:00', end: '2026-08-20T07:30:00' }),
    event({ id: 'fixture-dense-calendar-02', title: 'Dense design review', start: '2026-08-20T08:00:00', end: '2026-08-20T08:30:00' }),
    event({ id: 'fixture-dense-calendar-03', title: 'Dense research sync', start: '2026-08-20T13:30:00', end: '2026-08-20T14:00:00' }),
    event({ id: 'fixture-dense-calendar-04', title: 'Dense provider handoff', start: '2026-08-20T14:30:00', end: '2026-08-20T15:00:00', source: 'google', authority: 'google', sync_context: syncContext('acct-work', 'work-primary') }),
    event({ id: 'fixture-dense-calendar-05', title: 'Dense focus review', start: '2026-08-20T15:30:00', end: '2026-08-20T16:00:00' }),
    event({ id: 'fixture-dense-calendar-06', title: 'Dense release check', start: '2026-08-20T17:00:00', end: '2026-08-20T17:30:00' })
  ];
  var nextEventSequence = 12;
  var eventEditOperations = {};
  var promotionOperations = {};
  var quarantinedOperations = [
    { operation_id: 'fixture-paused-001', provider: 'google', operation: 'patch', jin_id: 'e8', recurrence_key: 'master', account_id: 'acct-work', account_alias: 'Work', calendar_id: 'work-primary', calendar_name: 'Team Calendar', pause_reason: 'provider_permission_changed' }
  ];
  if (googleScenario() === 'fresh-unconfigured') quarantinedOperations = [];

  function eventEditToken(item) {
    return 'fixture-event:' + item.id + ':' + item.sequence;
  }

  function syncTodayProjectionEvent(updatedEvent) {
    if (!fixtures || !fixtures.today_projection) return;
    var agenda = fixtures.today_projection.agenda;
    [agenda.all_day_events, agenda.timed_events].forEach(function syncAgendaRows(rows) {
      rows.forEach(function syncAgendaRow(row) {
        if (row.id !== updatedEvent.id) return;
        row.title = updatedEvent.title;
        row.start = updatedEvent.start;
        row.end = updatedEvent.end;
        row.is_all_day = updatedEvent.is_all_day;
        row.start_tzid = updatedEvent.start_tzid;
        row.floating = updatedEvent.floating;
        row.updated = updatedEvent.updated;
      });
    });
  }

  function attachNoteBacklink(noteId, eventId, edgeType) {
    var sourceNote = notes.find(function findSourceNote(item) { return item.id === noteId; });
    if (!sourceNote) throw new Error('Note not found: ' + noteId);
    var targetEvent = events.find(function findTargetEvent(item) { return item.id === eventId; });
    if (!targetEvent) throw new Error('Event not found: ' + eventId);
    var existing = targetEvent.backlinks.find(function findBacklink(link) {
      return link.source_id === noteId && link.edge_type === edgeType;
    });
    if (!existing) {
      targetEvent.backlinks.push({
        source_id: noteId,
        source_kind: 'note',
        edge_type: edgeType,
        label: sourceNote.title,
      });
    }
    return { edge_type: edgeType, source_id: noteId, target_id: eventId };
  }
  function linkNoteReference(noteId, targetId) {
    var sourceNote = notes.find(function findReferenceSource(item) { return item.id === noteId; });
    if (!sourceNote) throw new Error('Note not found: ' + noteId);
    var target = notes.find(function findTargetNote(item) { return item.id === targetId; });
    if (!target) {
      target = tasks.find(function findTargetTask(item) { return item.id === targetId; });
    }
    if (!target) {
      target = events.find(function findTargetEvent(item) { return item.id === targetId; });
    }
    if (!target) throw new Error('Reference target not found: ' + targetId);
    if (!sourceNote.links.some(function sameLink(link) { return link.target === targetId && link.edge_type === 'references'; })) {
      sourceNote.links.push({ target: targetId, edge_type: 'references' });
    }
    if (!target.backlinks.some(function sameBacklink(link) { return link.source_id === noteId && link.edge_type === 'references'; })) {
      target.backlinks.push({ source_id: noteId, source_kind: 'note', edge_type: 'references', label: 'referenced-by', source_title: sourceNote.title });
    }
    return { edge_type: 'references', source_id: noteId, target_id: targetId };
  }
  var fixtures = {
    list_lists: lists,
    list_tags: tags,
    list_tasks: tasks,
    list_folders: folders,
    list_notes: notes,
    today_agenda: { date: '2026-08-20', display_tz: 'UTC', all_day_events: [
      { id: 'e3', title: 'Q3 Review', start: '2026-08-20', end: '2026-08-21', is_all_day: true, start_tzid: null, floating: false, status: 'confirmed', source: 'jin', authority: 'jin', ical_uid: null, derived_from: null, recurrence_unexpanded: false, created: NOW, updated: NOW, display_start: 'all-day', originating_task: null, prep_notes: [] }
    ], timed_events: [
      { id: 'e1', title: 'Sprint Planning', start: '2026-08-20T09:00:00', end: '2026-08-20T10:30:00', is_all_day: false, start_tzid: null, floating: false, status: 'confirmed', source: 'jin', authority: 'jin', ical_uid: null, derived_from: null, recurrence_unexpanded: false, created: NOW, updated: NOW, display_start: '09:00', originating_task: null, prep_notes: [] },
      { id: 'e2', title: 'Team Standup', start: '2026-08-20T10:00:00', end: '2026-08-20T10:15:00', is_all_day: false, start_tzid: null, floating: false, status: 'confirmed', source: 'jin', authority: 'jin', ical_uid: null, derived_from: null, recurrence_unexpanded: false, created: NOW, updated: NOW, display_start: '10:00', originating_task: null, prep_notes: [] },
      { id: 'e8', title: 'Partner review', start: '2026-08-20T11:00:00', end: '2026-08-20T12:00:00', is_all_day: false, start_tzid: null, floating: false, status: 'confirmed', source: 'google', authority: 'google', ical_uid: 'fixture-work-e8@google', derived_from: null, recurrence_unexpanded: false, created: NOW, updated: NOW, display_start: '11:00', originating_task: null, prep_notes: [], sync_context: syncContext('acct-work', 'work-primary') }
    ] },
    auth_status: { state: 'disconnected', account: null, expires_at: null, backend: 'none' },
    app_config: { root_path: '/Users/fixture/Jin shared folder', display_tz: 'UTC', comparison_tzs: [], calendar_id: null, schema_version: 3 },
    get_config: { root_path: '/Users/fixture/Jin shared folder', display_tz: 'UTC', comparison_tzs: [], calendar_id: null, schema_version: 3 }
  };
  function todayTask(id, title, due, bucket) {
    return { id: id, title: title, status: 'todo', priority: 'high', due: due, list: 'Work', position: id, parent: null, agenda_bucket: bucket || null };
  }
  function syncTodayProjectionTask(updatedTask) {
    if (!fixtures || !fixtures.today_projection) return;
    var projection = fixtures.today_projection;
    var date = String(updatedTask.due || '').slice(0, 10);
    var list = lists.find(function findTaskList(item) { return item.id === updatedTask.list; });
    var lanes = ['attention_tasks', 'due_tasks', 'flexible_tasks'];
    lanes.forEach(function removeTaskFromLane(name) {
      projection[name] = projection[name].filter(function keepOtherTask(item) { return item.id !== updatedTask.id; });
    });
    if ((updatedTask.status !== 'todo' && updatedTask.status !== 'doing') || updatedTask.deleted_at !== null) return;
    if (date === projection.current_date) {
      projection.due_tasks.push({ id: updatedTask.id, title: updatedTask.title, status: updatedTask.status,
        priority: updatedTask.priority, due: updatedTask.due, list: list ? list.name : updatedTask.list,
        position: updatedTask.position, parent: updatedTask.parent, agenda_bucket: null });
    }
  }
  fixtures.today_projection = {
    agenda: clone(fixtures.today_agenda), current_date: '2026-08-20', is_current_date: true,
    attention_tasks: [todayTask('t1', 'Reply to the design review email with the complete workspace rationale', '2026-08-19', null)],
    due_tasks: [todayTask('t2', 'Draft Q3 planning doc', '2026-08-20', null)],
    flexible_tasks: [todayTask('t6', 'Book dentist appointment', null, 'flexible')],
    active_events: [{ event_id: 'e1', start_utc: 1787216400, end_utc: 1787221800, minutes: 35 }],
    next_event: { event_id: 'e2', start_utc: 1787220000, end_utc: 1787220900, minutes: 20 },
    generated_at_utc: NOW
  };
  fixtures.today_projection.agenda.timed_events.push({
    id: 'e9', title: 'Prepare stakeholder notes', start: '2026-08-20T12:15:00', end: '2026-08-20T13:00:00', is_all_day: false,
    start_tzid: null, floating: false, status: 'confirmed', source: 'jin', authority: 'jin', ical_uid: null,
    derived_from: 't3', recurrence_unexpanded: false, created: NOW, updated: NOW, display_start: '12:15',
    originating_task: { id: 't3', title: 'Prepare stakeholder notes' }, prep_notes: [{ id: 'n3', title: 'Nanquim studies' }]
  });
  var notificationState = {
    platform: 'macos', permission: 'prompt',
    reason: 'macOS has not asked for notification permission yet.',
    can_request: true, can_open_settings: true, settings_scope: 'notification_center'
  };
  var invitationNotificationsEnabled = true;
  var notificationCapabilities = {
    can_mark_read: true, can_defer: true, can_dismiss: true,
    can_respond: false, can_complete_task: false, can_open_source: true,
    recurrence_scopes: [], disabled_reason: null
  };
  function notificationCommon(fields) {
    return Object.assign({
      source_revision: 'fixture-revision-1', status: 'active', version: 1,
      read_at: null, visible_after: null, created_at: NOW, updated_at: NOW,
      requested_action: null, action_state: null, action_error: null,
      native_state: 'not_requested', resolution_origin: null, source_reason: null,
      schema_version: 1
    }, fields);
  }
  var notificationItems = [
    notificationCommon({
      id: 'notification-invite-recurring',
      source_key: 'google/acct-work/work-primary/google-recurring-1/2026-08-20T11:00:00Z',
      kind: 'calendar_invitation', account_id: 'acct-work', account_alias: 'Work',
      calendar_id: 'work-primary', calendar_name: 'Team Calendar', canonical_event_id: 'e8',
      google_event_id: 'google-recurring-instance-1',
      recurrence: {
        type: 'instance', instance_google_event_id: 'google-recurring-instance-1',
        recurring_event_id: 'google-recurring-1', original_start: '2026-08-20T11:00:00Z',
        original_start_tzid: 'America/Sao_Paulo'
      },
      title: 'Partner roadmap review', organizer_name: 'Morgan Chen',
      organizer_email: 'host@partner.example', start: '2026-08-20T11:00:00Z',
      end: '2026-08-20T12:00:00Z', all_day: false, timezone: 'America/Sao_Paulo',
      location: 'Google Meet', self_email: 'work@example.com',
      provider_response_status: 'needsAction', etag: 'fixture-etag-1',
      provider_subject: 'work@example.com', auth_generation: 4, route_generation: 5,
      capabilities: Object.assign({}, notificationCapabilities, {
        can_respond: true, recurrence_scopes: ['this_occurrence', 'entire_series']
      })
    }),
    notificationCommon({
      id: 'notification-task-reminder',
      source_key: 'task/t1/2026-07-01T10:00:00Z', kind: 'task_reminder',
      occurrence_key: '2026-07-01T10:00:00Z', task_id: 't1',
      title: 'Reply to the design review email', scheduled_at: NOW,
      list_name: 'Work', project_name: 'Launch', task_edit_token: 'fixture-task-t1',
      native_state: 'submitted',
      capabilities: Object.assign({}, notificationCapabilities, { can_complete_task: true })
    }),
    notificationCommon({
      id: 'notification-invite-pending',
      source_key: 'google/acct-personal/personal-primary/google-pending-1/master',
      kind: 'calendar_invitation', account_id: 'acct-personal', account_alias: 'Personal',
      calendar_id: 'personal-primary', calendar_name: 'Personal', canonical_event_id: 'e7',
      google_event_id: 'google-pending-1', recurrence: { type: 'single' },
      title: 'Dinner planning', organizer_name: 'Avery Silva',
      organizer_email: 'avery@example.test', start: '2026-08-21T19:00:00Z',
      end: '2026-08-21T20:00:00Z', all_day: false, timezone: 'UTC', location: null,
      self_email: 'personal@example.com', provider_response_status: 'needsAction',
      etag: 'fixture-etag-2', provider_subject: 'personal@example.com',
      auth_generation: 2, route_generation: 3, status: 'action_pending',
      requested_action: 'maybe', action_state: 'queued', native_state: 'pending',
      capabilities: Object.assign({}, notificationCapabilities, { can_respond: true })
    }),
    notificationCommon({
      id: 'notification-invite-retryable',
      source_key: 'google/acct-work/work-primary/google-retryable-1/master',
      kind: 'calendar_invitation', account_id: 'acct-work', account_alias: 'Work',
      calendar_id: 'work-primary', calendar_name: 'Team Calendar', canonical_event_id: 'e9',
      google_event_id: 'google-retryable-1', recurrence: { type: 'single' },
      title: 'Vendor contract review', organizer_name: 'Sam Rivera',
      organizer_email: 'sam@vendor.example', start: '2026-08-22T15:00:00Z',
      end: '2026-08-22T15:30:00Z', all_day: false, timezone: 'UTC', location: 'Meet',
      self_email: 'work@example.com', provider_response_status: 'needsAction',
      etag: 'fixture-etag-3', provider_subject: 'work@example.com',
      auth_generation: 4, route_generation: 5, requested_action: 'refuse',
      action_state: 'failed_retryable',
      action_error: { code: 'provider_failed', message: 'Google is temporarily unavailable.', retryable: true },
      capabilities: Object.assign({}, notificationCapabilities, { can_respond: true })
    }),
    notificationCommon({
      id: 'notification-deferred-reminder', source_key: 'task/t2/deferred',
      kind: 'task_reminder', occurrence_key: 'deferred', task_id: 't2',
      title: 'Draft Q3 planning doc', scheduled_at: NOW, list_name: 'Work',
      project_name: null, task_edit_token: 'fixture-task-t2',
      visible_after: '2026-07-02T09:00:00Z',
      capabilities: Object.assign({}, notificationCapabilities, { can_complete_task: true })
    }),
    notificationCommon({
      id: 'notification-history-dismissed', source_key: 'task/t4/history',
      kind: 'task_reminder', occurrence_key: 'history', task_id: 't4',
      title: 'Water the plants', scheduled_at: NOW, list_name: 'Home',
      project_name: null, task_edit_token: 'fixture-task-t4', status: 'dismissed',
      source_reason: 'dismissed_by_user', capabilities: notificationCapabilities
    })
  ];
  var notificationPartialErrors = [{
    source_kind: 'calendar_invitation', source_key: 'google/acct-work/work-primary/broken-event',
    code: 'canonical_event_invalid', message: 'One calendar event could not be refreshed.',
    updated_at: NOW
  }];

  function notificationById(id) {
    return notificationItems.find(function findNotification(item) { return item.id === id; });
  }

  // Recovery uses the normal fixture's known queued and retryable records. The
  // explicit name makes browser scenarios intentional and rejects typos rather
  // than silently returning a different state.
  function notificationScenario() {
    var scenario = fixtureStorageGet('jin.fixture.notificationsScenario');
    if (scenario && scenario !== 'recovery') {
      throw new Error('Unsupported Jin notifications scenario: ' + scenario);
    }
    return scenario;
  }

  function requireNotificationInput(options) {
    notificationScenario();
    var input = options.input || {};
    var item = notificationById(input.item_id);
    if (!item) throw new Error('Notification not found: ' + input.item_id);
    var expected = input.expected_version;
    if (expected === undefined) expected = input.expected_item_version;
    if (expected !== item.version) {
      throw { code: 'stale_item', message: 'This notification changed; review the latest state.', retryable: true, item: clone(item) };
    }
    return { input: input, item: item };
  }

  function notificationSummary() {
    notificationScenario();
    var visible = notificationItems.filter(function visibleNotification(item) {
      return (item.status === 'active' || item.status === 'action_pending')
        && (invitationNotificationsEnabled || item.kind !== 'calendar_invitation')
        && (item.visible_after === null || item.visible_after <= NOW);
    });
    return {
      visible_unread: visible.filter(function unreadNotification(item) { return item.read_at === null; }).length,
      visible_total: visible.length,
      pending: visible.filter(function pendingNotification(item) { return item.status === 'action_pending'; }).length,
      errors: visible.filter(function failedNotification(item) { return item.action_error !== null; }).length,
      partial_error_count: notificationPartialErrors.filter(function visibleNotificationError(error) {
        return invitationNotificationsEnabled || error.source_kind !== 'calendar_invitation';
      }).length
    };
  }

  function clone(value) {
    if (value === undefined) return value;
    if (typeof window.structuredClone === 'function') return window.structuredClone(value);
    return JSON.parse(JSON.stringify(value));
  }

  // Stored fixture occurrences mirror the native bridge's stable task identities.
  var fixtureSeries = {};
  try {
    var savedRecurrences = JSON.parse(fixtureStorageGet('jin.fixture.recurringTasksState') || 'null');
    if (savedRecurrences && savedRecurrences.version === 2) {
      tasks = savedRecurrences.tasks; fixtureSeries = savedRecurrences.series;
      nextTaskSequence = savedRecurrences.nextTaskSequence; fixtures.list_tasks = tasks;
      tasks.forEach(syncTodayProjectionTask);
    }
  } catch (_) { /* malformed fixture state restores the deterministic seed */ }
  function saveFixtureRecurrences() {
    if (Object.keys(fixtureSeries).length) fixtureStorageSet('jin.fixture.recurringTasksState', JSON.stringify({ version: 2, tasks: tasks, series: fixtureSeries, nextTaskSequence: nextTaskSequence }));
  }
  function markFixtureException(item) {
    if (item.recurrence_instance || item.parent) item.recurrence_exception = true;
    var parent = tasks.find(function (candidate) { return candidate.id === item.parent; });
    if (parent && parent.recurrence_instance) parent.recurrence_exception = true;
  }
  function recurrenceOwner(item) {
    return item.recurrence_instance ? tasks.find(function (candidate) { return candidate.id === item.recurrence_instance.owner_task_id; }) : item;
  }
  function occurrenceDate(rule, ordinal) {
    var anchor = new Date(rule.anchor_due.slice(0, 10) + 'T00:00:00Z');
    var n = ordinal - 1;
    var interval = rule.interval || 1;
    if (rule.frequency === 'monthly' || rule.frequency === 'yearly') {
      var day = anchor.getUTCDate();
      anchor.setUTCDate(1);
      anchor.setUTCMonth(anchor.getUTCMonth() + n * interval * (rule.frequency === 'yearly' ? 12 : 1));
      var last = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 0)).getUTCDate();
      anchor.setUTCDate(Math.min(day, last));
    } else if (rule.frequency === 'weekly' && rule.weekdays && rule.weekdays.length) {
      if (n) {
        var weekdays = Array.from(new Set(rule.weekdays)).sort();
        var anchorDay = (anchor.getUTCDay() + 6) % 7 + 1;
        var first = weekdays.filter(function (day) { return day > anchorDay; });
        var offset;
        if (n <= first.length) offset = first[n - 1] - anchorDay;
        else {
          var rest = n - first.length - 1;
          offset = (Math.floor(rest / weekdays.length) + 1) * interval * 7 + weekdays[rest % weekdays.length] - anchorDay;
        }
        anchor.setUTCDate(anchor.getUTCDate() + offset);
      }
    } else anchor.setUTCDate(anchor.getUTCDate() + n * interval * (rule.frequency === 'weekly' ? 7 : 1));
    return anchor.toISOString().slice(0, 10) + rule.anchor_due.slice(10);
  }
  function recurrenceAllowed(rule, sequence, due) {
    return !(rule.end.kind === 'count' && sequence > rule.end.count)
      && !(rule.end.kind === 'until' && due.slice(0, 10) > rule.end.date);
  }
  function recurrenceEffect(item) {
    var instance = item.recurrence_instance;
    var next = instance && tasks.filter(function (candidate) {
      var other = candidate.recurrence_instance;
      return other && other.series_id === instance.series_id && other.revision === instance.revision
        && other.sequence > instance.sequence && !other.detached && !candidate.deleted_at
        && ['todo', 'doing'].indexOf(candidate.status) !== -1;
    }).sort(function (a, b) { return a.recurrence_instance.sequence - b.recurrence_instance.sequence; })[0];
    return { created_ids: [], next_occurrence_id: next ? next.id : null, next_due: next ? next.due : null, preserved_exception_count: 0, retired_count: 0 };
  }
  function materializeOccurrence(owner, state, sequence, due, predecessor) {
    var series = owner.recurrence_series;
    var present = tasks.find(function (candidate) {
      var i = candidate.recurrence_instance;
      return i && i.series_id === series.series_id && i.revision === series.revision && (i.sequence === sequence || (predecessor && i.completion_predecessor_id === predecessor));
    });
    if (present) return present;
    var copy = clone(state.template);
    copy.id = 'fixture-occurrence-' + series.series_id + '-' + series.revision + '-' + sequence;
    copy.due = due; copy.status = 'todo'; copy.completed_at = null; copy.deleted_at = null;
    copy.recurrence_series = null; copy.recurrence_exception = false; copy.agenda_bucket = null;
    copy.completion_history = []; copy.recurrence = clone(series.rule);
    copy.reminders = (copy.reminders || []).filter(function (reminder) { return reminder.kind === 'relative'; });
    copy.recurrence_instance = { owner_task_id: owner.id, series_id: series.series_id, revision: series.revision, sequence: sequence, originally_scheduled_due: due, completion_predecessor_id: predecessor || null, detached: false };
    var list = lists.find(function (candidate) { return candidate.id === copy.list; });
    copy.board_column_id = list && list.workflow_kind === 'board' ? list.initial_column_id : null;
    tasks.push(copy);
    state.children.forEach(function (child, index) {
      var generatedChild = clone(child);
      generatedChild.id = copy.id + '-child-' + (index + 1); generatedChild.parent = copy.id;
      generatedChild.status = 'todo'; generatedChild.completed_at = null; generatedChild.deleted_at = null;
      generatedChild.due = null; generatedChild.reminders = []; generatedChild.agenda_bucket = null;
      tasks.push(generatedChild);
    });
    syncTodayProjectionTask(copy);
    return copy;
  }
  function maintainFixtureRecurrences() {
    Object.keys(fixtureSeries).forEach(function (ownerId) {
      var owner = tasks.find(function (candidate) { return candidate.id === ownerId; });
      var series = owner && owner.recurrence_series;
      if (!series || !series.enabled || series.rule.mode !== 'scheduled') return;
      var rule = series.rule;
      var today = fixtures.today_projection.current_date;
      var target = series.upcoming_count == null ? 10 : series.upcoming_count;
      var upcoming = tasks.filter(function (candidate) {
        var i = candidate.recurrence_instance;
        return i && i.series_id === series.series_id && i.revision === series.revision && !i.detached
          && ['todo', 'doing'].indexOf(candidate.status) !== -1 && candidate.due && candidate.due.slice(0, 10) >= today;
      }).length;
      // Binary seek avoids iterating through years of skipped scheduled slots.
      var state = fixtureSeries[ownerId];
      var low = Math.max(2, state.nextSequence || 2), high = low;
      while (high < 1000000 && occurrenceDate(rule, high).slice(0, 10) < today) high *= 2;
      while (low < high) { var middle = Math.floor((low + high) / 2); if (occurrenceDate(rule, middle).slice(0, 10) < today) low = middle + 1; else high = middle; }
      for (var ordinal = low; upcoming < target; ordinal++) {
        var due = occurrenceDate(rule, ordinal);
        if (!recurrenceAllowed(rule, ordinal, due)) break;
        var before = tasks.length;
        materializeOccurrence(owner, state, ordinal, due, null);
        if (tasks.length > before) upcoming++;
        state.nextSequence = ordinal + 1;
      }
    });
  }
  function configureFixtureRecurrence(item, input) {
    var owner = recurrenceOwner(item);
    var old = owner && owner.recurrence_series;
    var count = input.recurrence_upcoming_count;
    if (count != null && (!Number.isInteger(count) || count < 1 || count > 365)) throw new Error('Keep upcoming entries must be from 1 through 365');
    if (count != null && input.clear_recurrence) throw new Error('Cannot stop Repeat and set upcoming entries together');
    var instance = item.recurrence_instance;
    if (input.recurrence_expected && (!old || input.recurrence_expected.series_id !== old.series_id || input.recurrence_expected.revision !== old.revision || input.recurrence_expected.enabled !== old.enabled)) throw new Error('Repeat changed elsewhere; reload repeat settings before applying changes');
    if (!input.recurrence && !input.clear_recurrence) {
      if (!old || !old.enabled || count == null) throw new Error('Enable Repeat before changing upcoming entries');
      if (input.recurrence_scope !== 'this_and_following') throw new Error('Changing upcoming entries requires This and following scope');
      if (owner.id !== item.id && (!instance || instance.detached || instance.revision !== old.revision || instance.series_id !== old.series_id || ['todo', 'doing'].indexOf(item.status) === -1)) throw new Error('Select an active occurrence from the current recurrence revision');
      old.upcoming_count = count;
      var beforeCount = tasks.length; maintainFixtureRecurrences();
      item.recurrence_effect = recurrenceEffect(item); item.recurrence_effect.created_ids = tasks.slice(beforeCount).map(function (candidate) { return candidate.id; });
      return;
    }
    if (old && old.enabled) {
      var ownerStop = input.clear_recurrence && owner.id === item.id;
      if (!ownerStop && (!instance || instance.detached || instance.revision !== old.revision || instance.series_id !== old.series_id)) throw new Error('Select an occurrence from the current recurrence revision');
      if (!input.clear_recurrence && (input.recurrence_scope !== 'this_and_following' || ['done', 'cancelled', 'deleted'].indexOf(item.status) !== -1)) throw new Error('Changing Repeat requires an active occurrence and This and following scope');
    }
    if (!input.clear_recurrence && (!item.due || item.parent || ['done', 'cancelled', 'deleted'].indexOf(item.status) !== -1)) throw new Error('Repeat requires an active parent task with a due date');
    var effect = { created_ids: [], next_occurrence_id: null, next_due: null, preserved_exception_count: 0, retired_count: 0 };
    if (old && old.enabled) {
      tasks.forEach(function (candidate) {
        var i = candidate.recurrence_instance;
        if (candidate.id === item.id || !i || i.series_id !== old.series_id || i.revision !== old.revision || candidate.status === 'done' || candidate.deleted_at) return;
        if (!(input.clear_recurrence && owner.id === item.id) && i.sequence < instance.sequence + (input.clear_recurrence ? 1 : 0)) return;
        var children = tasks.filter(function (child) { return child.parent === candidate.id && !child.deleted_at; });
        if (candidate.recurrence_exception || candidate.status !== 'todo' || children.some(function (child) { return child.recurrence_exception || child.status !== 'todo'; })) {
          i.detached = true; effect.preserved_exception_count++;
        } else {
          candidate.deleted_at = NOW; candidate.status = 'deleted'; effect.retired_count++;
          children.forEach(function (child) { child.deleted_at = NOW; child.status = 'deleted'; });
          syncTodayProjectionTask(candidate);
        }
      });
    }
    if (input.clear_recurrence) { if (old) old.enabled = false; item.recurrence_effect = effect; return; }
    var rule = clone(input.recurrence);
    var revision = old && old.enabled ? old.revision + 1 : 1;
    rule.series_id = old && old.enabled ? old.series_id : 'fixture-series-' + item.id + '-' + String(nextTaskSequence++);
    rule.anchor_due = item.due; rule.sequence = 1;
    owner = owner || item;
    owner.recurrence_series = { schema_version: 2, series_id: rule.series_id, enabled: true, revision: revision, rule: rule, upcoming_count: count == null ? old && old.upcoming_count || 10 : count, outstanding_task_id: item.id };
    item.recurrence = clone(rule); item.recurrence_exception = false;
    item.recurrence_instance = { owner_task_id: owner.id, series_id: rule.series_id, revision: revision, sequence: 1, originally_scheduled_due: item.due, completion_predecessor_id: null, detached: false };
    fixtureSeries[owner.id] = { template: clone(item), children: clone(tasks.filter(function (child) { return child.parent === item.id && !child.deleted_at; })) };
    var before = tasks.length;
    maintainFixtureRecurrences();
    var nextEffect = recurrenceEffect(item); effect.next_occurrence_id = nextEffect.next_occurrence_id; effect.next_due = nextEffect.next_due; effect.created_ids = tasks.slice(before).map(function (candidate) { return candidate.id; });
    item.recurrence_effect = effect;
  }
  function completeFixtureOccurrence(item) {
    var owner = recurrenceOwner(item), series = owner && owner.recurrence_series, i = item.recurrence_instance;
    if (!series || !series.enabled || !i || i.detached || i.revision !== series.revision || series.rule.mode !== 'completion' || series.outstanding_task_id !== item.id) return;
    var sequence = i.sequence + 1;
    var completionRule = Object.assign({}, series.rule, { anchor_due: NOW });
    var due = occurrenceDate(completionRule, 2);
    if (series.rule.anchor_due.length === 10) due = due.slice(0, 10);
    if (!recurrenceAllowed(series.rule, sequence, due)) return;
    var next = materializeOccurrence(owner, fixtureSeries[owner.id], sequence, due, item.id);
    series.outstanding_task_id = next.id;
  }

  function calendarScenario() {
    var scenario = fixtureStorageGet('jin.fixture.calendarScenario');
    if (scenario && scenario !== 'dense') {
      throw new Error('Unsupported Jin calendar scenario: ' + scenario);
    }
    return scenario;
  }

  function calendarEventById(id) {
    var source = calendarScenario() === 'dense' ? events.concat(denseCalendarEvents) : events;
    return source.find(function findCalendarEvent(item) { return item.id === id; });
  }

  function fixtureCalendarProjection(input) {
    if (!input || !/^\d{4}-\d{2}-\d{2}$/.test(input.from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(input.to || '') || input.to < input.from) {
      throw new Error('calendar_range_projection requires an inclusive from/to date window');
    }
    function previousDate(date) { return new Date(Date.parse(date + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10); }
    function continuations(start, end) {
      var dates = [];
      var cursor = new Date(Date.parse(start + 'T00:00:00Z') + 86400000);
      var last = Date.parse(end + 'T00:00:00Z');
      while (cursor.getTime() <= last) {
        var date = cursor.toISOString().slice(0, 10);
        if (date >= input.from && date <= input.to) dates.push(date);
        cursor = new Date(cursor.getTime() + 86400000);
      }
      return dates;
    }
    var projectionEvents = calendarScenario() === 'dense' ? events.concat(denseCalendarEvents) : events;
    var entries = projectionEvents.filter(function active(item) { return item.status !== 'cancelled'; }).map(function project(item) {
      var allDay = Boolean(item.is_all_day);
      var floating = Boolean(item.floating);
      var startDisplay = allDay ? item.start.slice(0, 10) : item.start.length === 16 ? item.start + ':00' : item.start;
      var endDisplay = allDay ? previousDate(item.end.slice(0, 10)) : item.end.length === 16 ? item.end + ':00' : item.end;
      var startDate = startDisplay.slice(0, 10);
      var endDate = endDisplay.slice(0, 10);
      if (endDate < startDate) endDate = startDate;
      if (startDate > input.to || endDate < input.from) return null;
      var startUtc = allDay || floating ? null : new Date(startDisplay + 'Z').toISOString().replace('.000', '');
      var endUtc = allDay || floating ? null : new Date(endDisplay + 'Z').toISOString().replace('.000', '');
      return {
        event_id: item.id, title: item.title,
        slot_state: allDay ? 'all_day' : floating ? 'floating' : 'anchored',
        start_date: startDate, end_date: endDate,
        start_display: startDisplay, end_display: endDisplay,
        start_utc: startUtc, end_utc: endUtc,
        continuation_dates: continuations(startDate, endDate),
        elapsed_minutes: Math.max(0, (Date.parse(item.end + (allDay ? 'T00:00:00Z' : 'Z')) - Date.parse(item.start + (allDay ? 'T00:00:00Z' : 'Z'))) / 60000),
        start_tzid: item.start_tzid, end_tzid: item.end_tzid,
        is_all_day: allDay, floating: floating,
        start_resolution: allDay || floating ? null : 'exact',
        end_resolution: allDay || floating ? null : 'exact',
        temporal_editable: true, temporal_disabled_reason: null
      };
    }).filter(Boolean);
    entries.sort(function sortProjection(a, b) {
      return a.start_date.localeCompare(b.start_date) || a.start_display.localeCompare(b.start_display) || a.event_id.localeCompare(b.event_id);
    });
    return { from: input.from, to: input.to, display_tz: fixtures.app_config.display_tz, entries: entries };
  }

  // Browser-fixture temporal authority. The fixture intentionally supports a
  // small, deterministic set of named zones used by visual scenarios; it never
  // consults the browser's local zone to resolve a wall time.
  function fixtureEventTemporalPreview(input) {
    input = input || {};
    var allDay = Boolean(input.is_all_day);
    var floating = Boolean(input.floating);
    var startZone = input.start_tzid || null;
    var endZone = input.end_tzid || startZone;
    var base = { start_resolution: null, end_resolution: null, start_display: String(input.start || ''), end_display: String(input.end || ''), start_tzid: startZone, end_tzid: endZone, is_all_day: allDay, floating: floating, start_note: null, end_note: null };
    if (allDay || floating) return Object.assign(base, { status: 'ok', schedulable: true, errors: [], start_utc: null, end_utc: null, elapsed_minutes: null });
    function validZone(zone) { try { new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(new Date()); return true; } catch (_) { return false; } }
    if (!validZone(startZone) || !validZone(endZone)) {
      return Object.assign(base, { status: 'invalid_timezone', schedulable: false, start_utc: null, end_utc: null, elapsed_minutes: null, errors: [{ field: !validZone(startZone) ? 'start_tzid' : 'end_tzid', code: 'invalid_timezone', message: 'Invalid timezone.' }] });
    }
    function asUtc(wall, zone) {
      var match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(wall));
      if (!match) return null;
      var wanted = Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +(match[6] || 0));
      function offsetAt(guess) {
        var fields = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(guess));
        function value(type) { var part = fields.find(function find(p) { return p.type === type; }); return +(part && part.value || 0); }
        return Date.UTC(value('year'), value('month') - 1, value('day'), value('hour'), value('minute'), value('second')) - guess;
      }
      // Two passes converge for ordinary dates, including BRT/Denver winter
      // and summer offsets, without using the browser's host zone.
      var resolved = wanted - offsetAt(wanted);
      resolved = wanted - offsetAt(resolved);
      return new Date(resolved).toISOString().replace('.000', '');
    }
    var startUtc = asUtc(input.start, startZone); var endUtc = asUtc(input.end, endZone);
    if (!startUtc || !endUtc) return Object.assign(base, { status: 'invalid_value', schedulable: false, start_utc: null, end_utc: null, elapsed_minutes: null, errors: [{ field: 'start', code: 'invalid_value', message: 'Invalid date or time.' }] });
    var elapsed = (Date.parse(endUtc) - Date.parse(startUtc)) / 60000;
    if (elapsed <= 0) return Object.assign(base, { status: 'non_positive_duration', schedulable: false, start_utc: startUtc, end_utc: endUtc, elapsed_minutes: elapsed, errors: [{ field: 'duration', code: 'non_positive_duration', message: 'End must be after start.' }] });
    return Object.assign(base, { status: 'ok', schedulable: true, errors: [], start_utc: startUtc, end_utc: endUtc, elapsed_minutes: elapsed, start_resolution: 'exact', end_resolution: 'exact' });
  }

  window.__TAURI_INTERNALS__ = {
    invoke: function invoke(cmd, args) {
      var options = args || {};
      if (cmd === 'open_external_url') {
        window.__JIN_EXTERNAL_OPEN_CALLS__ = window.__JIN_EXTERNAL_OPEN_CALLS__ || [];
        window.__JIN_EXTERNAL_OPEN_CALLS__.push(String(options.url || ''));
        return fixtureStorageGet('jin.fixture.externalOpenError') === 'true'
          ? Promise.reject({ code: 1, kind: 'other', message: 'Fixture browser opening failed.', retriable: false })
          : Promise.resolve();
      }
      if (cmd === 'resolve_note_link_preview') {
        var previewUrl = String(options.url || '');
        if (/maps\.app\.goo\.gl/i.test(previewUrl)) {
          return Promise.resolve({
            title: 'Google Maps location', imageDataUrl: null,
            resolvedUrl: 'https://www.google.com/maps/place/SAKA+Museum/@-8.7895889,115.1431983,17z'
          });
        }
        if (!/^https?:\/\//i.test(previewUrl)) return Promise.reject(new Error('Fixture preview URL must be public HTTP(S)'));
        return Promise.resolve({
          title: /claude\.com/i.test(previewUrl) ? 'Claude pricing' : 'Example link',
          imageDataUrl: 'data:image/png;base64,' + btoa(String.fromCharCode.apply(null, FIXTURE_IMAGE_BYTES)),
          resolvedUrl: previewUrl
        });
      }
      if (cmd === 'get_launch_state') {
        return Promise.resolve(fixtureStorageGet('jin.fixture.rootUnavailable') === 'true'
          ? { mode: 'root_unavailable', root: '/Users/fixture/Missing', reason: 'Your previously selected Jin folder is unavailable.', env_locked: false }
          : firstRunEnabled()
          ? { mode: 'first_run', state: clone(firstRunState()), suggested_root: '/Users/fixture/Jin' }
          : { mode: 'ready', root: activeRoot() });
      }
      if (cmd === 'choose_first_run_root' || cmd === 'choose_existing_vault_folder') {
        var pickerMode = fixtureStorageGet('jin.fixture.firstRunPicker');
        if (pickerMode === 'cancel') return Promise.resolve(null);
        if (pickerMode === 'error') return Promise.reject({ code: 1, kind: 'other', message: 'Fixture picker error.', retriable: true });
        return Promise.resolve('/Users/fixture/Jin');
      }
      if (cmd === 'select_first_run_root' || cmd === 'select_new_vault') {
        var selectedFirstRun = firstRunState();
        selectedFirstRun.selected_root = String(options.path || '/Users/fixture/Jin');
        selectedFirstRun.step = 'storage';
        saveFirstRunState(selectedFirstRun);
        return Promise.resolve(clone(selectedFirstRun));
      }
      if (cmd === 'attach_existing_vault' || cmd === 'switch_store_root') {
        if (fixtureStorageGet('jin.fixture.attachError') === 'true') {
          return Promise.reject({ code: 1, kind: 'other', message: 'That vault is not available yet. Let syncing finish, then try again.', retriable: true });
        }
        fixtureStorageSet('jin.fixture.activeRoot', String(options.path || '/Users/fixture/Jin'));
        fixtureStorageSet('jin.fixture.firstRun', 'false');
        fixtureStorageSet('jin.fixture.firstRunState', JSON.stringify({ schema_version: 1, status: 'completed', step: 'review', selected_root: String(options.path || '/Users/fixture/Jin') }));
        return Promise.resolve();
      }
      if (cmd === 'switch_verified_portable_workspace') {
        var verifiedMigrationMode = fixtureStorageGet('jin.fixture.databaseHealthScenario');
        if (verifiedMigrationMode === 'migration-switch-fail') {
          return Promise.reject({ code: 4, kind: 'conflict', message: 'Portable copy no longer matches its verified inventory.', retriable: false });
        }
        fixtureStorageSet('jin.fixture.activeRoot', String(options.path || '/Users/fixture/Jin'));
        fixtureStorageSet('jin.fixture.firstRun', 'false');
        return Promise.resolve();
      }
      if (cmd === 'close_store_root') {
        fixtureStorageRemove('jin.fixture.activeRoot');
        fixtureStorageSet('jin.fixture.firstRun', 'true');
        fixtureStorageSet('jin.fixture.firstRunState', JSON.stringify({ schema_version: 1, status: 'in_progress', step: 'welcome', selected_root: null }));
        return Promise.resolve();
      }
      if (cmd === 'save_first_run_step') {
        var movedFirstRun = firstRunState();
        movedFirstRun.step = String(options.step || 'welcome');
        saveFirstRunState(movedFirstRun);
        return Promise.resolve(clone(movedFirstRun));
      }
      if (cmd === 'complete_first_run') {
        var completedFirstRun = firstRunState();
        if (!completedFirstRun.selected_root) return Promise.reject({ code: 2, kind: 'usage', message: 'Choose a storage folder before finishing setup.', retriable: false });
        fixtureStorageSet('jin.fixture.firstRun', 'false');
        fixtureStorageSet('jin.fixture.firstRunState', JSON.stringify(Object.assign({}, completedFirstRun, { status: 'completed' })));
        return Promise.resolve();
      }
      if (cmd === 'recover_store_root') {
        fixtureStorageRemove('jin.fixture.rootUnavailable');
        fixtureStorageSet('jin.fixture.firstRun', 'false');
        fixtureStorageSet('jin.fixture.firstRunState', JSON.stringify({ schema_version: 1, status: 'completed', step: 'review', selected_root: String(options.path || '/Users/fixture/Jin') }));
        return Promise.resolve();
      }
      if (cmd === 'retry_root_unavailable') {
        if (fixtureStorageGet('jin.fixture.rootUnavailable') !== 'restored') {
          return Promise.reject({ code: 1, kind: 'other', message: 'Jin still cannot open the selected storage folder.', retriable: true });
        }
        fixtureStorageRemove('jin.fixture.rootUnavailable');
        return Promise.resolve();
      }
      if (cmd === 'workspace_status' || cmd === 'refresh_workspace_projection') {
        try {
          return Promise.resolve(clone(workspaceStatus()));
        } catch (error) {
          return Promise.reject(error);
        }
      }
      if (cmd === 'database_health' || cmd === 'check_database_health') {
        try {
          return Promise.resolve(clone(databaseHealth(cmd === 'check_database_health')));
        } catch (error) {
          return Promise.reject(error);
        }
      }
      if (cmd === 'preview_portable_migration') {
        var migrationScenario = fixtureStorageGet('jin.fixture.databaseHealthScenario') || 'healthy';
        if (!options || !options.destination) return Promise.reject({ code: 2, kind: 'usage', message: 'Choose an empty destination first.', retriable: false });
        var migrationBlocked = migrationScenario === 'migration-blocked' || migrationScenario === 'blocked' || migrationScenario === 'reintroduced';
        return Promise.resolve({ sourceMode: 'legacy', canPrepareMigration: !migrationBlocked, reason: migrationBlocked ? 'Local notification or outbox work still needs attention.' : null, canonical: { notes: 14, tasks: 8, events: 3, lists: 2, tags: 4, collections: 1, attachments: 2, files: 34 }, excludedOperational: ['search index', 'Notification Center', 'reminder delivery', 'calendar connection state', 'credentials'], sourcePreserved: true, credentialsNeedReconnect: true, externalSyncPauseRequired: true, confirmationId: migrationBlocked ? null : 'fixture-portable-migration', destinationLabel: 'Selected folder' });
      }
      if (cmd === 'migrate_to_portable_workspace') {
        var migrationMode = fixtureStorageGet('jin.fixture.databaseHealthScenario');
        if (migrationMode === 'migration-fail') return Promise.reject({ code: 1, kind: 'other', message: 'Fixture verification failed.', retriable: true });
        if (!options || options.confirmationId !== 'fixture-portable-migration' || !options.destination) return Promise.reject({ code: 2, kind: 'usage', message: 'Migration confirmation has expired.', retriable: false });
        return Promise.resolve({ migrated: true, restartRequired: true, canonicalFiles: 34, credentialsNeedReconnect: true, completedAt: '2026-07-01T10:07:00Z' });
      }
      if (cmd === 'repair_notification_center') {
        if (fixtureStorageGet('jin.fixture.databaseHealthRefuseRepair') === 'true') {
          return Promise.reject({ code: 3, kind: 'conflict', message: 'Pending notification work prevents repair.', retriable: true });
        }
        if (!options || options.confirmationId !== 'fixture-notification-repair') {
          return Promise.reject({ code: 2, kind: 'usage', message: 'Repair confirmation has expired.', retriable: false });
        }
        fixtureStorageSet('jin.fixture.databaseHealthRepaired', 'true');
        return Promise.resolve({ repaired: true, duplicateDiagnosticsRemoved: 2, backupLocation: "Jin's private local recovery folder", backupCreatedAt: '2026-07-01T10:06:00Z', validation: { integrityOk: true, foreignKeyViolations: 0 }, queuedResponsesPreserved: fixtureStorageGet('jin.fixture.databaseHealthScenario') === 'reintroduced' ? 1 : 0, recurrenceReceiptRecorded: true });
      }
      if (cmd === 'rebuild_database_index') {
        if (fixtureStorageGet('jin.fixture.databaseHealthRefuseRepair') === 'true') return Promise.reject({ code: 3, kind: 'conflict', message: 'Workspace requires attention.', retriable: true });
        fixtureStorageSet('jin.fixture.databaseHealthRepaired', 'true');
        return Promise.resolve({ rebuilt: true, backupCreated: true, completedAt: '2026-07-01T10:06:00Z' });
      }
      if (cmd === 'open_workspace_folder') {
        window.__JIN_WORKSPACE_OPEN_CALLS__ = window.__JIN_WORKSPACE_OPEN_CALLS__ || [];
        window.__JIN_WORKSPACE_OPEN_CALLS__.push('/Users/fixture/Jin shared folder');
        return fixtureStorageGet('jin.fixture.workspaceOpenError') === 'true'
          ? Promise.reject({ code: 1, kind: 'other', message: 'Fixture could not open the workspace folder.', retriable: true })
          : Promise.resolve();
      }
      if (cmd === 'export_files') {
        var exportMode = fixtureStorageGet('jin.fixture.exportMode');
        if (exportMode === 'collision') {
          return Promise.reject({ code: 2, kind: 'usage', message: 'destination already exists', retriable: false });
        }
        if (exportMode === 'error') {
          return Promise.reject({ code: 1, kind: 'other', message: 'Fixture export failed before a verified manifest was written.', retriable: true });
        }
        return Promise.resolve({
          dest: String(options.dest || '/Users/fixture/Jin export'),
          file_count: 14,
          included_audit: true,
          files: ['notes/Travel plans.md', 'tasks/Pack.md', 'jin-export-manifest.json'],
          verified: true
        });
      }
      if (cmd === 'plugin:dialog|open') {
        var dialogOptions = options.options || {};
        if (dialogOptions.directory === true && dialogOptions.multiple !== true) {
          var exportPicker = fixtureStorageGet('jin.fixture.exportPicker');
          if (exportPicker === 'cancel') return Promise.resolve(null);
          if (exportPicker === 'error') return Promise.reject({ code: 1, kind: 'other', message: 'Fixture export folder picker failed.', retriable: true });
          return Promise.resolve('/Users/fixture/Jin export');
        }
        if (dialogOptions.multiple === true || dialogOptions.directory === true) {
          return Promise.reject(new Error('Jin fixture only supports one image file'));
        }
        return Promise.resolve('/tmp/jin-fixture-note-image.png');
      }
      if (cmd === 'list_lists') {
        return Promise.resolve(clone(lists));
      }
      if (cmd === 'create_list') {
        var listInput = options.input || {};
        var kind = listInput.workflow_kind === 'board' ? 'board' : 'checklist';
        var listId = 'fixture-list-' + String(lists.length + 1);
        var newList = { id: listId, name: String(listInput.name || 'New list'), color: listInput.color || 'accent', icon: listInput.icon || 'list', position: 'z' + String(lists.length), parent_id: null, view: 'list', sort_mode: 'manual', workflow_kind: kind, columns: kind === 'board' ? [
          { id: listId + '-queue', name: 'Queue', position: 'V', type: 'queue' },
          { id: listId + '-progress', name: 'In Progress', position: 'W', type: 'in_progress' },
          { id: listId + '-done', name: 'Done', position: 'X', type: 'done' }
        ] : [], initial_column_id: kind === 'board' ? listId + '-queue' : null, is_default: false, task_count: 0, sections: [] };
        lists.push(newList);
        return Promise.resolve(clone(newList));
      }
      if (cmd === 'edit_list') {
        var editableList = lists.find(function findEditable(item) { return item.id === options.id; });
        if (!editableList) return Promise.reject(new Error('List not found: ' + options.id));
        ['name', 'color', 'icon', 'view', 'sort_mode'].forEach(function updateList(key) {
          if (Object.prototype.hasOwnProperty.call(options.input || {}, key)) editableList[key] = options.input[key];
        });
        return Promise.resolve(clone(editableList));
      }
      if (cmd === 'create_section' || cmd === 'rename_section' || cmd === 'reorder_section' || cmd === 'delete_section') {
        var sectionList = lists.find(function findSectionList(item) { return item.id === options.list_id; });
        if (!sectionList) return Promise.reject({ code: 3, kind: 'not_found', message: 'List not found: ' + options.list_id, retriable: false });
        var sections = sectionList.sections || (sectionList.sections = []);
        var selectedSection = sections.find(function findSection(item) { return item.id === options.section_id; });
        if (cmd === 'create_section') {
          var sectionName = String((options.input || {}).name || '').trim();
          if (!sectionName) return Promise.reject({ code: 2, kind: 'usage', message: 'Section name cannot be empty.', retriable: false });
          if (sections.some(function duplicate(item) { return item.name.toLocaleLowerCase() === sectionName.toLocaleLowerCase(); })) return Promise.reject({ code: 2, kind: 'usage', message: 'A section with that name already exists.', retriable: false });
          var createdSection = { id: 'fixture-section-' + nextSectionSequence++, list_id: sectionList.id, name: sectionName, position: 'z' + sections.length, task_count: 0 };
          sections.push(createdSection);
          return Promise.resolve(clone(createdSection));
        }
        if (!selectedSection) return Promise.reject({ code: 3, kind: 'not_found', message: 'Section not found: ' + options.section_id, retriable: false });
        if (cmd === 'rename_section') {
          var renamedSection = String((options.input || {}).name || '').trim();
          if (!renamedSection) return Promise.reject({ code: 2, kind: 'usage', message: 'Section name cannot be empty.', retriable: false });
          selectedSection.name = renamedSection;
          return Promise.resolve(clone(selectedSection));
        }
        if (cmd === 'reorder_section') {
          selectedSection.position = String((options.input || {}).position || selectedSection.position);
          return Promise.resolve(clone(selectedSection));
        }
        tasks.forEach(function clearSection(item) { if (item.list === sectionList.id && item.section_id === selectedSection.id) item.section_id = null; });
        sectionList.sections = sections.filter(function retainSection(item) { return item.id !== selectedSection.id; });
        return Promise.resolve();
      }
      if (cmd === 'preview_workflow_setup') {
        var setupList = lists.find(function findSetup(item) { return item.id === options.id; });
        if (!setupList || setupList.workflow_kind) return Promise.reject(new Error('Workflow already set up'));
        var members = tasks.filter(function member(item) { return item.list === options.id && item.deleted_at === null; });
        return Promise.resolve({ list_id: options.id, target: options.target, snapshot: 'fixture:' + options.id + ':' + members.length, todo: members.filter(function countTodo(item) { return item.status === 'todo'; }).length, doing: members.filter(function countDoing(item) { return item.status === 'doing'; }).length, done: members.filter(function countDone(item) { return item.status === 'done'; }).length, cancelled: members.filter(function countCancelled(item) { return item.status === 'cancelled'; }).length, subtasks: members.filter(function countChild(item) { return item.parent !== null; }).length });
      }
      if (cmd === 'apply_workflow_setup') {
        var applyList = lists.find(function findApply(item) { return item.id === options.id; });
        if (!applyList || applyList.workflow_kind) return Promise.reject(new Error('Workflow already set up'));
        var applyMembers = tasks.filter(function member(item) { return item.list === options.id && item.deleted_at === null; });
        if (options.snapshot !== 'fixture:' + options.id + ':' + applyMembers.length) return Promise.reject(new Error('The list changed. Review it again.'));
        applyList.workflow_kind = options.target;
        applyList.columns = options.target === 'board' ? [
          { id: applyList.id + '-queue', name: 'Queue', position: 'V', type: 'queue' },
          { id: applyList.id + '-progress', name: 'In Progress', position: 'W', type: 'in_progress' },
          { id: applyList.id + '-done', name: 'Done', position: 'X', type: 'done' }
        ] : [];
        applyList.initial_column_id = options.target === 'board' ? applyList.id + '-queue' : null;
        applyMembers.forEach(function assign(item) {
          if (options.target === 'board' && item.status !== 'cancelled') item.board_column_id = applyList.id + '-' + (item.status === 'doing' ? 'progress' : item.status === 'done' ? 'done' : 'queue');
          if (options.target === 'checklist' && item.status === 'doing') item.status = 'todo';
        });
        return Promise.resolve(clone(applyList));
      }
      if (cmd === 'create_board_column' || cmd === 'rename_board_column' || cmd === 'reorder_board_column' || cmd === 'change_board_column_type' || cmd === 'set_board_column_color' || cmd === 'delete_board_column' || cmd === 'set_initial_board_column') {
        var boardList = lists.find(function findBoard(item) { return item.id === options.id; });
        if (!boardList || boardList.workflow_kind !== 'board') return Promise.reject(new Error('Board not found'));
        var boardColumn = boardList.columns.find(function findColumn(item) { return item.id === options.column_id; });
        if (cmd !== 'create_board_column' && !boardColumn) return Promise.reject(new Error('Column not found'));
        if (cmd === 'set_initial_board_column') {
          if (!boardColumn || (boardColumn.type !== 'queue' && boardColumn.type !== 'none')) return Promise.reject(new Error('Initial column must be Queue or No status change'));
          boardList.initial_column_id = boardColumn.id;
        }
        if (cmd === 'create_board_column') boardList.columns.push({ id: boardList.id + '-column-' + (boardList.columns.length + 1), name: options.name, position: 'z' + boardList.columns.length, type: options.column_type });
        if (cmd === 'rename_board_column' && boardColumn) boardColumn.name = options.name;
        if (cmd === 'reorder_board_column' && boardColumn) boardColumn.position = options.position;
        if (cmd === 'change_board_column_type' && boardColumn) {
          if (tasks.some(function occupied(item) { return item.board_column_id === boardColumn.id; })) return Promise.reject(new Error('Move tasks before changing this column type'));
          if (boardList.initial_column_id === boardColumn.id && options.column_type !== 'queue' && options.column_type !== 'none') return Promise.reject(new Error('Initial column must be Queue or No status change'));
          if (boardColumn.type === 'done' && options.column_type !== 'done' && boardList.columns.filter(function done(item) { return item.type === 'done'; }).length === 1) return Promise.reject(new Error('Keep at least one Done column'));
          boardColumn.type = options.column_type;
        }
        if (cmd === 'set_board_column_color' && boardColumn) {
          if (options.color === null || options.color === undefined) delete boardColumn.color;
          else {
            try { boardColumn.color = normalizeJinColor(options.color); }
            catch (error) { return Promise.reject(error); }
          }
        }
        if (cmd === 'delete_board_column' && boardColumn) {
          var occupied = tasks.filter(function inColumn(item) { return item.board_column_id === boardColumn.id; });
          var replacement = boardList.columns.find(function findReplacement(item) { return item.id === options.replacement_id && item.id !== boardColumn.id; });
          if (boardColumn.type === 'done' && boardList.columns.filter(function done(item) { return item.type === 'done'; }).length === 1) return Promise.reject(new Error('Keep at least one Done column'));
          if (boardList.initial_column_id === boardColumn.id && (!replacement || (replacement.type !== 'queue' && replacement.type !== 'none'))) return Promise.reject(new Error('Choose a new initial column'));
          if (occupied.length && !replacement) return Promise.reject(new Error('Choose a destination for tasks in this column'));
          if (occupied.some(function incompatible(item) { return !((item.status === 'todo' && (replacement.type === 'queue' || replacement.type === 'none')) || (item.status === 'doing' && (replacement.type === 'in_progress' || replacement.type === 'none')) || (item.status === 'done' && replacement.type === 'done')); })) return Promise.reject(new Error('Replacement cannot hold every task'));
          occupied.forEach(function moveOut(item) { item.board_column_id = replacement.id; });
          if (boardList.initial_column_id === boardColumn.id) boardList.initial_column_id = replacement.id;
          boardList.columns = boardList.columns.filter(function retain(item) { return item.id !== boardColumn.id; });
        }
        return Promise.resolve(clone(boardList));
      }
      if (cmd === 'reorder_list') {
        var listIndex = lists.findIndex(function findList(item) { return item.id === options.id; });
        if (listIndex === -1) return Promise.reject(new Error('List not found: ' + options.id));
        lists[listIndex].position = String(options.position || '');
        return Promise.resolve(clone(lists[listIndex]));
      }
      if (cmd === 'maintain_task_recurrences') { maintainFixtureRecurrences(); saveFixtureRecurrences(); return Promise.resolve({ changed: false }); }
      if (cmd === 'delete_task') {
        var deleting = tasks.find(function (candidate) { return candidate.id === options.id; });
        if (!deleting) return Promise.reject(new Error('Task not found'));
        if (deleting.recurrence_series && deleting.recurrence_series.enabled) configureFixtureRecurrence(deleting, { clear_recurrence: true });
        deleting.status = 'deleted'; deleting.deleted_at = NOW; deleting.recurrence_exception = true;
        tasks.filter(function (candidate) { return candidate.parent === deleting.id; }).forEach(function (child) { child.status = 'deleted'; child.deleted_at = NOW; });
        syncTodayProjectionTask(deleting); saveFixtureRecurrences(); return Promise.resolve(clone(deleting));
      }
      if (cmd === 'list_tasks') {
        var matchingTasks = tasks.filter(function matchesTask(item) {
          if (!options.include_deleted && item.deleted_at !== null) return false;
          if (options.list !== undefined && item.list !== options.list) return false;
          if (options.status !== undefined && item.status !== options.status) return false;
          if (options.priority !== undefined && item.priority !== options.priority) return false;
          if (options.tag !== undefined && item.tags.indexOf(options.tag) === -1) return false;
          return true;
        });
        return Promise.resolve(clone(matchingTasks.map(function listProjection(item) {
          return Object.assign({}, item, { body: '' });
        })));
      }
      if (cmd === 'get_task') {
        var taskDetail = tasks.find(function findTask(item) { return item.id === options.id; });
        if (!taskDetail) return Promise.reject(new Error('Task not found: ' + options.id));
        return Promise.resolve(clone(taskDetail));
      }
      if (cmd === 'create_task') {
        var createInput = options.input || {};
        var title = String(createInput.title || '').trim();
        if (!title) return Promise.reject(new Error('Task title cannot be empty'));
        var parentId = createInput.parent === undefined ? null : createInput.parent;
        if (parentId !== null) {
          var parentTask = tasks.find(function findParent(item) { return item.id === parentId; });
          if (!parentTask) return Promise.reject(new Error('Parent task not found: ' + parentId));
          if (parentTask.parent !== null) return Promise.reject(new Error('A subtask cannot have its own subtasks'));
        }
        var destination = lists.find(function findDestination(item) { return item.id === (createInput.list || 'inbox'); });
        var requestedSection = createInput.section_id === undefined ? null : createInput.section_id;
        if (requestedSection !== null && (!destination || !(destination.sections || []).some(function findSection(item) { return item.id === requestedSection; }))) {
          return Promise.reject({ code: 3, kind: 'not_found', message: 'Section not found: ' + requestedSection, retriable: false });
        }
        var chosenColumn = destination && destination.workflow_kind === 'board'
          ? destination.columns.find(function exactColumn(item) { return item.id === (createInput.board_column_id || destination.initial_column_id); }) || destination.columns.find(function queueColumn(item) { return item.type === 'queue'; }) || destination.columns.find(function neutralColumn(item) { return item.type === 'none'; })
          : null;
        var createdTask = task({
          id: 'fixture-task-' + String(nextTaskSequence++).padStart(3, '0'),
          title: title,
          body: String(createInput.body || ''),
          priority: String(createInput.priority || 'none'),
          due: createInput.due === undefined ? null : createInput.due,
          list: String(createInput.list || 'inbox'),
          section_id: requestedSection,
          board_column_id: chosenColumn ? chosenColumn.id : null,
          status: chosenColumn ? chosenColumn.type === 'done' ? 'done' : chosenColumn.type === 'in_progress' ? 'doing' : 'todo' : 'todo',
          completed_at: chosenColumn && chosenColumn.type === 'done' ? NOW : null,
          tags: clone(createInput.tags || []),
          reminders: clone(createInput.reminders || []),
          parent: parentId,
          position: ''
        });
        tasks.push(createdTask);
        if (createInput.recurrence) configureFixtureRecurrence(createdTask, { recurrence: createInput.recurrence, recurrence_upcoming_count: createInput.recurrence_upcoming_count });
        syncTodayProjectionTask(createdTask);
        saveFixtureRecurrences();
        return Promise.resolve(clone(createdTask));
      }
      if (cmd === 'edit_task') {
        var taskIndex = tasks.findIndex(function findTaskIndex(item) { return item.id === options.id; });
        if (taskIndex === -1) return Promise.reject(new Error('Task not found: ' + options.id));
        var input = options.input || {};
        var targetTask = tasks[taskIndex];
        var snapshot = clone(targetTask);
        if ((input.recurrence || input.clear_recurrence) && input.recurrence_scope === 'this_occurrence') return Promise.reject(new Error('Repeat requires This and following scope'));
        var editableKeys = ['title', 'body', 'priority', 'due', 'list', 'tags', 'section_id', 'reminders', 'parent'];
        editableKeys.forEach(function applyEdit(key) {
          if (Object.prototype.hasOwnProperty.call(input, key)) tasks[taskIndex][key] = clone(input[key]);
        });
        if (input.clear_due) tasks[taskIndex].due = null;
        if (input.clear_section) tasks[taskIndex].section_id = null;
        if (input.clear_parent) tasks[taskIndex].parent = null;
        try {
          if (input.recurrence || input.clear_recurrence || input.recurrence_upcoming_count != null) configureFixtureRecurrence(targetTask, input);
          else {
            if (targetTask.recurrence_instance || targetTask.parent) targetTask.recurrence_exception = true;
            var parent = tasks.find(function (candidate) { return candidate.id === targetTask.parent; });
            if (parent && parent.recurrence_instance) parent.recurrence_exception = true;
          }
        } catch (error) { tasks[taskIndex] = snapshot; return Promise.reject(error); }
        maintainFixtureRecurrences();
        tasks[taskIndex].updated = NOW;
        syncTodayProjectionTask(tasks[taskIndex]);
        saveFixtureRecurrences();
        return Promise.resolve(clone(tasks[taskIndex]));
      }
      if (cmd === 'set_task_status') {
        var statusTask = tasks.find(function findStatusTask(item) { return item.id === options.id; });
        if (!statusTask) return Promise.reject(new Error('Task not found: ' + options.id));
        var requestedStatus = String(options.status || 'todo');
        var statusList = lists.find(function findStatusList(item) { return item.id === statusTask.list; });
        if (statusList && statusList.workflow_kind === 'board' && requestedStatus !== 'cancelled') {
          var currentColumn = statusList.columns.find(function exactCurrent(item) { return item.id === statusTask.board_column_id; });
          var targetColumn = requestedStatus === 'todo'
            ? currentColumn && (currentColumn.type === 'queue' || currentColumn.type === 'none') ? currentColumn : statusList.columns.find(function initial(item) { return item.id === statusList.initial_column_id; })
            : requestedStatus === 'doing'
              ? currentColumn && (currentColumn.type === 'in_progress' || currentColumn.type === 'none') ? currentColumn : statusList.columns.find(function progress(item) { return item.type === 'in_progress'; }) || statusList.columns.find(function neutral(item) { return item.type === 'none'; })
              : currentColumn && currentColumn.type === 'done' ? currentColumn : statusList.columns.find(function done(item) { return item.type === 'done'; });
          if (!targetColumn) return Promise.reject(new Error('No compatible Board column'));
          statusTask.board_column_id = targetColumn ? targetColumn.id : null;
        }
        statusTask.status = requestedStatus;
        statusTask.completed_at = requestedStatus === 'done' ? statusTask.completed_at || NOW : null;
        if (requestedStatus === 'done') completeFixtureOccurrence(statusTask);
        markFixtureException(statusTask);
        maintainFixtureRecurrences();
        statusTask.recurrence_effect = recurrenceEffect(statusTask);
        statusTask.updated = NOW;
        syncTodayProjectionTask(statusTask);
        saveFixtureRecurrences();
        return Promise.resolve(clone(statusTask));
      }
      if (cmd === 'move_task') {
        var moveTask = tasks.find(function findMoveTask(item) { return item.id === options.id; });
        if (!moveTask) return Promise.reject(new Error('Task not found: ' + options.id));
        var moveInput = options.input || {};
        var targetListId = moveInput.list_id === undefined ? moveTask.list : moveInput.list_id;
        var targetList = lists.find(function findTarget(item) { return item.id === targetListId; });
        if (!targetList) return Promise.reject(new Error('List not found: ' + targetListId));
        if (moveInput.section_id && !targetList.sections.some(function findSection(item) { return item.id === moveInput.section_id; })) {
          return Promise.reject(new Error('Section not found'));
        }
        var nextStatus = moveTask.status;
        var nextColumn = null;
        if (targetList.workflow_kind === 'board') {
          if (moveInput.board_column_id) {
            var explicitColumn = targetList.columns.find(function findTargetColumn(item) { return item.id === moveInput.board_column_id; });
            if (!explicitColumn) return Promise.reject(new Error('Column not found'));
            if (nextStatus === 'cancelled') return Promise.reject(new Error('Restore Cancelled work before moving it into a column'));
            nextColumn = explicitColumn;
            nextStatus = explicitColumn.type === 'done' ? 'done' : explicitColumn.type === 'in_progress' ? 'doing' : explicitColumn.type === 'none' && nextStatus === 'doing' ? 'doing' : 'todo';
          } else if (nextStatus !== 'cancelled') {
            nextColumn = targetList.columns.find(function matchingCurrent(item) { return item.id === moveTask.board_column_id && ((nextStatus === 'todo' && (item.type === 'queue' || item.type === 'none')) || (nextStatus === 'doing' && (item.type === 'in_progress' || item.type === 'none')) || (nextStatus === 'done' && item.type === 'done')); })
              || (nextStatus === 'todo' ? targetList.columns.find(function initial(item) { return item.id === targetList.initial_column_id; }) : null)
              || targetList.columns.find(function matchingType(item) { return item.type === (nextStatus === 'done' ? 'done' : nextStatus === 'doing' ? 'in_progress' : 'queue'); })
              || (nextStatus === 'doing' ? targetList.columns.find(function neutral(item) { return item.type === 'none'; }) : null);
            if (!nextColumn && nextStatus === 'doing' && moveInput.confirm_doing_to_checklist) {
              nextStatus = 'todo';
              nextColumn = targetList.columns.find(function initial(item) { return item.id === targetList.initial_column_id; });
            }
            if (!nextColumn) return Promise.reject(new Error('Board has no matching column'));
          }
        } else {
          if (moveInput.board_column_id) return Promise.reject(new Error('A List has no board columns'));
          if (targetList.workflow_kind === 'checklist' && nextStatus === 'doing') {
            if (!moveInput.confirm_doing_to_checklist) return Promise.reject(new Error('Confirm resetting In Progress work to unchecked'));
            nextStatus = 'todo';
          }
        }
        moveTask.list = targetListId;
        if (moveInput.section_id !== undefined) moveTask.section_id = moveInput.section_id;
        moveTask.board_column_id = nextColumn ? nextColumn.id : null;
        moveTask.status = nextStatus;
        moveTask.completed_at = nextStatus === 'done' ? moveTask.completed_at || NOW : null;
        if (moveInput.position !== undefined) moveTask.position = moveInput.position;
        moveTask.updated = NOW;
        if (nextStatus === 'done') completeFixtureOccurrence(moveTask);
        markFixtureException(moveTask);
        maintainFixtureRecurrences();
        moveTask.recurrence_effect = recurrenceEffect(moveTask);
        syncTodayProjectionTask(moveTask); saveFixtureRecurrences();
        return Promise.resolve(clone(moveTask));
      }
      if (cmd === 'list_folders') {
        return Promise.resolve(clone(folders.map(function projectFolder(folder) {
          return Object.assign({}, folder, {
            note_count: notes.filter(function countActiveDirectMember(note) {
              return note.status === 'active' && note.folder_path === folder.path;
            }).length
          });
        })));
      }
      if (cmd === 'list_notes') {
        var matchingNotes = notes.filter(function matchesNote(item) {
          if (!options.include_deleted && item.status !== 'active') return false;
          if (options.folder !== undefined && item.folder_path !== options.folder) return false;
          if (options.tag !== undefined && item.tags.indexOf(options.tag) === -1) return false;
          return true;
        });
        return Promise.resolve(clone(matchingNotes));
      }
      if (cmd === 'archive_note' || cmd === 'restore_archived_note' || cmd === 'delete_note') {
        var lifecycleNote = notes.find(function findNote(item) { return item.id === options.id; });
        if (!lifecycleNote) return Promise.reject({ code: 3, message: 'Note not found' });
        if (cmd === 'archive_note') {
          lifecycleNote.status = 'archived'; lifecycleNote.deleted_at = null;
        } else if (cmd === 'restore_archived_note') {
          lifecycleNote.status = 'active'; lifecycleNote.deleted_at = null;
        } else {
          lifecycleNote.status_before_delete = lifecycleNote.status;
          lifecycleNote.status = 'deleted'; lifecycleNote.deleted_at = NOW;
        }
        lifecycleNote.updated = NOW;
        lifecycleNote.revision = (lifecycleNote.revision || 1) + 1;
        return Promise.resolve(clone(lifecycleNote));
      }
      if (cmd === 'restore_deleted_note') {
        var deletedNoteToRestore = notes.find(function findNote(item) { return item.id === options.id; });
        if (!deletedNoteToRestore || deletedNoteToRestore.status !== 'deleted') return Promise.reject({ code: 3, message: 'Deleted note not found' });
        if (options.expected_revision !== undefined && Number(options.expected_revision) !== Number(deletedNoteToRestore.revision)) return Promise.reject({ code: 9, message: 'Note revision changed' });
        deletedNoteToRestore.status = deletedNoteToRestore.status_before_delete === 'archived' ? 'archived' : 'active';
        delete deletedNoteToRestore.status_before_delete;
        deletedNoteToRestore.deleted_at = null;
        deletedNoteToRestore.updated = NOW; deletedNoteToRestore.revision += 1;
        return Promise.resolve(clone(deletedNoteToRestore));
      }
      if (cmd === 'move_note') {
        var noteToMove = notes.find(function findNote(item) { return item.id === options.id; });
        if (!noteToMove || noteToMove.status === 'deleted') return Promise.reject({ code: 3, message: 'Note not found' });
        noteToMove.folder_path = String(options.folder || '');
        noteToMove.updated = NOW;
        noteToMove.revision = (noteToMove.revision || 1) + 1;
        return Promise.resolve(clone(noteToMove));
      }
      if (cmd === 'list_capture_review') {
        var reviewItems = [];
        var today = NOW.slice(0, 10);
        tasks.forEach(function (item) { if (item.status !== 'done' && item.status !== 'cancelled' && item.parent === null && (item.list === 'inbox' || item.capture_review) && (!item.capture_review || (item.capture_review.state !== 'processed' && (!item.capture_review.return_on || item.capture_review.return_on <= today)))) reviewItems.push({ kind: 'task', id: item.id, title: item.title, created: item.created, return_on: item.capture_review && item.capture_review.return_on || null, state: item.capture_review && item.capture_review.state || 'pending' }); });
        notes.forEach(function (item) { if (item.capture_review && item.capture_review.state !== 'processed' && (!item.capture_review.return_on || item.capture_review.return_on <= today)) reviewItems.push({ kind: 'note', id: item.id, title: item.title, created: item.created, return_on: item.capture_review.return_on || null, state: item.capture_review.state }); });
        return Promise.resolve(clone(reviewItems));
      }
      if (cmd === 'set_capture_review') {
        var reviewInput = options.input || {}; var reviewItemsSource = reviewInput.kind === 'note' ? notes : tasks;
        var reviewed = reviewItemsSource.find(function (item) { return item.id === reviewInput.id; });
        if (!reviewed) return Promise.reject({ code: 3, message: 'Capture not found' });
        reviewed.capture_review = { state: reviewInput.state, return_on: reviewInput.return_on || null, processed_at: reviewInput.state === 'processed' ? NOW : null };
        return Promise.resolve();
      }
      if (cmd === 'capture') {
        var captureOptions = options || {}; var captureText = String(captureOptions.text || '').trim();
        if (!captureText) return Promise.reject({ code: 2, message: 'Text is required' });
        var captureLines = captureText.split(/\r?\n/);
        var captureTitle = captureLines.shift().trim();
        var captureBody = captureLines.join('\n');
        var captureReview = captureOptions.review ? { state: 'pending', return_on: captureOptions.return_on || null, processed_at: null } : null;
        if (captureOptions.as_task) { var capturedTask = task({ id: 'fixture-task-' + String(nextTaskSequence++).padStart(3, '0'), title: captureTitle, body: captureBody, list: captureOptions.list || 'inbox', capture_review: captureReview }); tasks.push(capturedTask); return Promise.resolve({ kind: 'task', id: capturedTask.id, data: clone(capturedTask) }); }
        var capturedNote = Object.assign({}, noteBase, { id: 'fixture-note-' + String(nextNoteSequence++), title: captureTitle, body_markdown: captureBody, excerpt: noteExcerpt(captureBody), tags: [], folder_path: '', capture_review: captureReview }); notes.push(capturedNote); return Promise.resolve({ kind: 'note', id: capturedNote.id, data: clone(capturedNote) });
      }
      if (cmd === 'review_capture_create_task') {
        var createReviewInput = options.input || {}; var reviewNote = notes.find(function (item) { return item.id === createReviewInput.note_id; });
        var createKey = String(createReviewInput.operation_id || '');
        if (captureReviewOperations[createKey]) return Promise.resolve(clone(captureReviewOperations[createKey]));
        if (!reviewNote || reviewNote.revision !== createReviewInput.expected_revision) return Promise.reject({ code: 4, message: 'Note changed. Refresh and try again.' });
        var createdReviewTask = task({ id: 'fixture-task-' + String(nextTaskSequence++).padStart(3, '0'), title: createReviewInput.title, body: createReviewInput.excerpt, list: createReviewInput.list || 'inbox' });
        tasks.push(createdReviewTask); reviewNote.links = reviewNote.links.concat([{ edge_type: 'references', target: createdReviewTask.id }]); reviewNote.capture_review = { state: 'processed', return_on: null, processed_at: NOW }; reviewNote.revision += 1;
        var createResult = { task: clone(createdReviewTask), note: clone(reviewNote) }; captureReviewOperations[createKey] = createResult;
        return Promise.resolve(clone(createResult));
      }
      if (cmd === 'review_capture_attach_event') {
        var attachReviewInput = options.input || {}; var attachedReviewNote = notes.find(function (item) { return item.id === attachReviewInput.note_id; }); var attachedReviewEvent = events.find(function (item) { return item.id === attachReviewInput.event_id; });
        var attachKey = String(attachReviewInput.operation_id || '');
        if (captureReviewOperations[attachKey]) return Promise.resolve(clone(captureReviewOperations[attachKey]));
        if (!attachedReviewNote || !attachedReviewEvent || attachedReviewNote.revision !== attachReviewInput.expected_revision) return Promise.reject({ code: 4, message: 'Capture changed. Refresh and try again.' });
        attachedReviewNote.links = attachedReviewNote.links.concat([{ edge_type: 'prep-for', target: attachedReviewEvent.id }]); attachedReviewNote.capture_review = { state: 'processed', return_on: null, processed_at: NOW }; attachedReviewNote.revision += 1;
        var attachResult = clone(attachedReviewNote); captureReviewOperations[attachKey] = attachResult;
        return Promise.resolve(clone(attachResult));
      }
      if (cmd === 'create_task_from_note' || cmd === 'create_event_prep_note') {
        var linkedInput = options.input || {};
        var linkedKey = String(linkedInput.operation_id || '');
        var linkedPayload = JSON.stringify({ command: cmd, input: linkedInput });
        if (!linkedKey) return Promise.reject({ code: 4, message: 'Operation id is required' });
        if (linkedCreationOperations[linkedKey]) {
          var previousCreation = linkedCreationOperations[linkedKey];
          if (previousCreation.payload !== linkedPayload) return Promise.reject({ code: 4, message: 'Operation payload changed' });
          return Promise.resolve(clone(previousCreation.result));
        }
        if (!String(linkedInput.title || '').trim()) return Promise.reject({ code: 4, message: 'Title is required' });
        var linkedResult;
        if (cmd === 'create_task_from_note') {
          var sourceNote = notes.find(function findSource(item) { return item.id === linkedInput.note_id; });
          if (!sourceNote || sourceNote.deleted_at) return Promise.reject({ code: 3, message: 'Source note not found' });
          if (sourceNote.revision !== linkedInput.expected_revision) return Promise.reject({ code: 4, message: 'Note revision is stale' });
          var selectedList = lists.find(function findList(item) { return item.id === (linkedInput.list || 'inbox'); });
          if (!selectedList) return Promise.reject({ code: 3, message: 'List not found' });
          var initialColumn = selectedList.workflow_kind === 'board' ? selectedList.columns.find(function queue(item) { return item.id === selectedList.initial_column_id; }) : null;
          var linkedTask = task({ id: 'fixture-task-' + String(nextTaskSequence++).padStart(3, '0'), title: linkedInput.title, body: linkedInput.excerpt, list: selectedList.id, board_column_id: initialColumn ? initialColumn.id : null, backlinks: [{ source_id: sourceNote.id, source_kind: 'note', edge_type: 'references', label: 'referenced-by', source_title: sourceNote.title }] });
          tasks.push(linkedTask);
          sourceNote.links = sourceNote.links.concat([{ target: linkedTask.id, edge_type: 'references' }]);
          sourceNote.outgoing_links = (sourceNote.outgoing_links || []).concat([{ target_id: linkedTask.id, target_kind: 'task', label: linkedTask.title, edge_type: 'references' }]);
          sourceNote.revision += 1;
          linkedResult = { task: linkedTask, note: sourceNote };
        } else {
          var linkedEvent = calendarEventById(linkedInput.event_id);
          if (!linkedEvent) return Promise.reject({ code: 3, message: 'Event not found' });
          var prepNoteId = 'fixture-note-' + String(nextNoteSequence++);
          var prepNote = Object.assign({}, noteBase, { id: prepNoteId, title: linkedInput.title, body_markdown: linkedInput.body, excerpt: linkedInput.body.slice(0, 160), tags: [], folder_path: '', links: [{ target: linkedEvent.id, edge_type: 'prep-for' }], outgoing_links: [{ target_id: linkedEvent.id, target_kind: 'event', label: linkedEvent.title, edge_type: 'prep-for' }], backlinks: [] });
          createdNoteIds[prepNoteId] = true;
          notes.push(prepNote);
          linkedEvent.backlinks = linkedEvent.backlinks.concat([{ source_id: prepNoteId, source_kind: 'note', edge_type: 'prep-for', label: prepNote.title }]);
          linkedResult = prepNote;
        }
        linkedCreationOperations[linkedKey] = { payload: linkedPayload, result: clone(linkedResult) };
        return Promise.resolve(clone(linkedResult));
      }
      if (cmd === 'create_note') {
        var createInput = options.input || {};
        var createdNoteId = 'fixture-note-' + String(nextNoteSequence++);
        var createdNote = Object.assign({}, noteBase, {
          id: createdNoteId,
          title: String(createInput.title || ''),
          body_markdown: String(createInput.body || ''),
          excerpt: String(createInput.body || '').slice(0, 160),
          tags: Array.isArray(createInput.tags) ? createInput.tags.slice() : [],
          folder_path: String(createInput.folder || '')
        });
        createdNoteIds[createdNoteId] = true;
        notes.push(createdNote);
        return Promise.resolve(clone(createdNote));
      }
      if (cmd === 'list_tags') {
        var tagInventory = Object.create(null);
        tags.forEach(function addDefinedTag(item) { tagInventory[item.slug] = clone(item); });
        notes.forEach(function addNoteTag(item) { (item.tags || []).forEach(function addMember(slug) { if (!tagInventory[slug]) tagInventory[slug] = { slug: slug, name: slug, color: 'accent', task_count: 0 }; }); });
        tasks.forEach(function countTaskTag(item) { (item.tags || []).forEach(function addTaskMember(slug) { if (!tagInventory[slug]) tagInventory[slug] = { slug: slug, name: slug, color: 'accent', task_count: 0 }; tagInventory[slug].task_count += 1; }); });
        return Promise.resolve(Object.keys(tagInventory).sort().map(function toTag(slug) { return tagInventory[slug]; }));
      }
      if (cmd === 'create_tag') {
        var tagName = String(options.name || '').trim();
        var tagSlug = tagName.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
        if (!tagSlug) return Promise.reject(new Error('tag name must contain letters or numbers'));
        var hasTag = tags.some(function matchTag(item) { return item.slug === tagSlug; }) || notes.some(function matchNote(item) { return (item.tags || []).includes(tagSlug); }) || tasks.some(function matchTask(item) { return (item.tags || []).includes(tagSlug); });
        if (hasTag) return Promise.reject(new Error('tag already exists: ' + tagSlug));
        var createdTag = { slug: tagSlug, name: tagName, color: ['accent', 'sky', 'danger', 'warning', 'success', 'purple', 'pink', 'orange'][Array.from(tagSlug).reduce(function sum(total, char) { return total + char.codePointAt(0); }, 0) % 8], task_count: 0 };
        tags.push(createdTag);
        return Promise.resolve(clone(createdTag));
      }
      if (cmd === 'set_tag_color') {
        var colorSlug = String(options.slug || '');
        var colorTag = tags.find(function findTag(item) { return item.slug === colorSlug; });
        if (!colorTag) { colorTag = { slug: colorSlug, name: colorSlug, color: 'accent', task_count: 0 }; tags.push(colorTag); }
        colorTag.color = String(options.color || 'accent');
        return Promise.resolve(clone(colorTag));
      }
      if (cmd === 'rename_tag') {
        var previousSlug = String(options.slug || '');
        var fixtureTag = tags.find(function findTag(item) { return item.slug === previousSlug; });
        if (!fixtureTag) { fixtureTag = { slug: previousSlug, name: previousSlug, color: 'accent', task_count: 0 }; tags.push(fixtureTag); }
        fixtureTag.name = String(options.name || previousSlug);
        return Promise.resolve(clone(fixtureTag));
      }
      if (cmd === 'delete_tag') {
        var deletedSlug = String(options.slug || '');
        var deleteIndex = tags.findIndex(function findTag(item) { return item.slug === deletedSlug; });
        if (deleteIndex >= 0) tags.splice(deleteIndex, 1);
        notes.forEach(function removeNoteTag(item) { item.tags = item.tags.filter(function keepTag(tag) { return tag !== deletedSlug; }); });
        tasks.forEach(function removeTaskTag(item) { item.tags = (item.tags || []).filter(function keepTag(tag) { return tag !== deletedSlug; }); });
        return Promise.resolve();
      }
      if (cmd === 'get_note') {
        var note = notes.find(function findNote(item) { return item.id === options.id; });
        if (!note) return Promise.reject(new Error('Note not found: ' + options.id));
        if (!createdNoteIds[note.id] && !note.body_markdown) {
          note.body_markdown = '# ' + note.title + '\n\nA deterministic note body for visual QA.\n\n> Ink is reserved for meaning, not atmosphere.';
        }
        return Promise.resolve(clone(note));
      }
      if (cmd === 'edit_note') {
        var editedNote = notes.find(function findNote(item) { return item.id === options.id; });
        if (!editedNote) return Promise.reject(new Error('Note not found: ' + options.id));
        var noteInput = options.input || {};
        if (noteInput.expected_revision !== undefined && Number(noteInput.expected_revision) !== editedNote.revision) {
          return Promise.reject({ code: 4, message: 'Note revision is stale', details: { expected_revision: noteInput.expected_revision, current_revision: editedNote.revision } });
        }
        if (noteInput.title !== undefined) editedNote.title = String(noteInput.title);
        if (noteInput.body !== undefined) {
          editedNote.body_markdown = String(noteInput.body);
          editedNote.excerpt = noteExcerpt(editedNote.body_markdown);
        }
        (noteInput.add_tags || []).forEach(function addTag(tag) { if (editedNote.tags.indexOf(tag) === -1) editedNote.tags.push(tag); });
        if (noteInput.rm_tags) editedNote.tags = editedNote.tags.filter(function keepTag(tag) { return noteInput.rm_tags.indexOf(tag) === -1; });
        editedNote.revision += 1; editedNote.updated = NOW;
        // The native edit response projects the saved model, while the list
        // projection contains the index-derived excerpt.
        return Promise.resolve(Object.assign({}, clone(editedNote), { excerpt: null }));
      }
      if (cmd === 'search_notes') {
        var needle = String(options.text || '').toLowerCase();
        return Promise.resolve(clone(notes.filter(function matchesLiteralNote(item) {
          return item.title.toLowerCase().indexOf(needle) !== -1 ||
            item.excerpt.toLowerCase().indexOf(needle) !== -1;
        })));
      }
      if (cmd === 'list_collections') {
        return Promise.resolve(clone(collections));
      }
      if (cmd === 'create_collection') {
        var inputCollection = options.input || {};
        var createdCollection = {
          schema_version: 1,
          id: 'collection-' + String(collections.length + 1),
          name: String(inputCollection.name || 'Untitled collection'),
          query: clone(inputCollection.query || { version: 1, filter: { op: 'all', clauses: [] }, sort: [], limit: null }),
          view: {}
        };
        collections.push(createdCollection);
        return Promise.resolve(clone(createdCollection));
      }
      if (cmd === 'rename_collection') {
        var renameCollection = collections.find(function findCollection(item) { return item.id === options.id; });
        if (!renameCollection) return Promise.reject(new Error('Collection not found: ' + options.id));
        renameCollection.name = String(options.name || '');
        return Promise.resolve(clone(renameCollection));
      }
      if (cmd === 'update_collection_query') {
        var updateCollection = collections.find(function findCollection(item) { return item.id === options.id; });
        if (!updateCollection) return Promise.reject(new Error('Collection not found: ' + options.id));
        updateCollection.query = clone((options.input || {}).query);
        return Promise.resolve(clone(updateCollection));
      }
      if (cmd === 'delete_collection') {
        collections = collections.filter(function keepCollection(item) { return item.id !== options.id; });
        return Promise.resolve();
      }
      if (cmd === 'evaluate_collection') {
        var evaluatedCollection = collections.find(function findCollection(item) { return item.id === options.id; });
        if (!evaluatedCollection) return Promise.reject(new Error('Collection not found: ' + options.id));
        var filter = evaluatedCollection.query && evaluatedCollection.query.filter;
        var evaluatedNotes = notes.filter(function matchesCollection(item) {
          if (!filter || filter.op === 'all') return true;
          if (filter.op === 'tag') return item.tags.indexOf(filter.value) !== -1;
          if (filter.op === 'status') return item.status === filter.value;
          if (filter.op === 'body_contains') return item.excerpt.toLowerCase().indexOf(String(filter.value || '').toLowerCase()) !== -1;
          return true;
        });
        return Promise.resolve(clone(evaluatedNotes));
      }
      if (cmd === 'list_note_revisions') {
        return Promise.resolve([1]);
      }
      if (cmd === 'preview_note_revision') {
        var previewNote = notes.find(function findNote(item) { return item.id === options.id; });
        if (!previewNote) return Promise.reject(new Error('Note not found: ' + options.id));
        return Promise.resolve({
          revision: Number(options.revision),
          title: previewNote.title,
          body_markdown: '# ' + previewNote.title + '\n\nA deterministic revision preview.',
          updated: previewNote.updated
        });
      }
      if (cmd === 'restore_note_revision') {
        var restoredNote = notes.find(function findNote(item) { return item.id === options.id; });
        if (!restoredNote) return Promise.reject(new Error('Note not found: ' + options.id));
        restoredNote.revision += 1;
        restoredNote.status = 'active'; restoredNote.deleted_at = null;
        restoredNote.updated = NOW;
        return Promise.resolve(clone(restoredNote));
      }
      if (cmd === 'import_attachment') {
        var source = String(options.source || '');
        var filename = source.split('/').pop() || 'attachment';
        var image = /\.(?:png|jpe?g|gif|webp)$/i.test(filename);
        return Promise.resolve({
          // A valid fixed digest keeps the browser fixture on the same strict
          // canonical URI path as native assets; it is not a permissive stub.
          sha256: image ? 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' : 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          mime: image ? 'image/png' : 'application/octet-stream',
          size: image ? 67 : 1,
          original_names: [filename]
        });
      }
      if (cmd === 'import_image_bytes') {
        var bytes = Array.isArray(options.bytes) ? options.bytes : [];
        var isFixturePng = bytes.length === FIXTURE_IMAGE_BYTES.length && bytes.every(function sameByte(value, index) { return value === FIXTURE_IMAGE_BYTES[index]; });
        if (!isFixturePng) return Promise.reject(new Error('Fixture accepts only the deterministic PNG payload'));
        return Promise.resolve({ sha256: FIXTURE_IMAGE_HASH, mime: 'image/png', size: bytes.length, original_names: [String(options.name || 'image.png')] });
      }
      if (cmd === 'resolve_image_attachment') {
        if (options.hash !== 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' && options.hash !== FIXTURE_IMAGE_HASH) {
          return Promise.reject(new Error('Fixture managed image not found'));
        }
        // 1×1 PNG, served only for the known canonical fixture asset.
        return Promise.resolve({ mime: 'image/png', bytes: FIXTURE_IMAGE_BYTES.slice() });
      }
      if (cmd === 'list_events') {
        var visibleEventSource = calendarScenario() === 'dense' ? events.concat(denseCalendarEvents) : events;
        var matchingEvents = visibleEventSource.filter(function matchesEvent(item) {
          if (!options.include_deleted && item.status === 'cancelled') return false;
          return true;
        });
        return Promise.resolve(clone(matchingEvents));
      }
      if (cmd === 'calendar_range_projection') return Promise.resolve(clone(fixtureCalendarProjection(options.input)));
      if (cmd === 'calendar_sync_activity') return Promise.resolve(calendarSyncActivity());
      if (cmd === 'event_temporal_preview') return Promise.resolve(clone(fixtureEventTemporalPreview(options.input)));
      if (cmd === 'set_timezones') {
        fixtures.app_config.display_tz = String(options.displayTz || 'UTC');
        fixtures.app_config.comparison_tzs = Array.isArray(options.comparisonTzs) ? options.comparisonTzs.slice() : [];
        fixtures.get_config = fixtures.app_config;
        return Promise.resolve(clone(fixtures.app_config));
      }
      if (cmd === 'list_google_accounts') return Promise.resolve(clone(googleAccounts));
      if (cmd === 'google_client_configured') return Promise.resolve(googleClientReady);
      if (cmd === 'google_oauth_mode_status') return Promise.resolve(clone(googleOAuthMode));
      if (cmd === 'set_google_oauth_mode') {
        if (options.mode !== 'comfort' && options.mode !== 'sovereign') return Promise.reject(new Error('Google OAuth mode must be comfort or sovereign'));
        googleOAuthMode.mode = options.mode;
        googleClientReady = options.mode === 'comfort' ? googleOAuthMode.publisher_available : false;
        googleAccounts.forEach(function pauseAccount(account) {
          if (account.state === 'connected') { account.state = 'needs_reauth'; account.auth_generation += 1; }
        });
        refreshSyncContexts();
        return Promise.resolve();
      }
      if (cmd === 'add_google_account') {
        var alias = String(options.alias || '').trim();
        if (!alias) return Promise.reject(new Error('account alias is required'));
        var addedAccount = { id: 'acct-' + String(googleAccounts.length + 1).padStart(3, '0'), alias: alias, principal: null, state: 'pending', auth_generation: 0, calendars: [] };
        googleAccounts.push(addedAccount);
        return Promise.resolve(clone(addedAccount));
      }
      if (cmd === 'import_google_client_json') {
        if (googleScenario() === 'import-cancel') return Promise.resolve(false);
        if (googleScenario() === 'import-invalid') return Promise.reject(new Error('The selected OAuth client is not a Desktop app JSON file.'));
        googleClientReady = true;
        return Promise.resolve(true);
      }
      if (cmd === 'connect_new_google_account') {
        var requestedAlias = String(options.alias || '').trim();
        var nextAlias = requestedAlias || ('Google ' + String(googleAccounts.length + 1));
        var newAccount = { id: 'acct-' + String(googleAccounts.length + 1).padStart(3, '0'), alias: nextAlias, principal: null, state: 'pending', auth_generation: 0, calendars: [] };
        googleAccounts.push(newAccount);
        newAccount.state = 'connected';
        newAccount.principal = nextAlias.toLowerCase().replace(/[^a-z0-9]+/g, '.') + '@example.com';
        newAccount.auth_generation += 1;
        newAccount.calendars.push({ account_id: newAccount.id, calendar_id: newAccount.id + '-primary', name: nextAlias, primary: true, access_role: 'owner', writable: true, enabled: true, available: true, route_generation: 1 });
        refreshSyncContexts();
        return Promise.resolve(clone(googleAccounts));
      }
      if (cmd === 'rename_google_account') {
        var renameAccount = googleAccounts.find(function findAccount(item) { return item.id === options.account_id; });
        if (!renameAccount) return Promise.reject(new Error('Google account not found'));
        var renamedAlias = String(options.alias || '').trim();
        if (!renamedAlias) return Promise.reject(new Error('account alias is required'));
        renameAccount.alias = renamedAlias;
        refreshSyncContexts();
        quarantinedOperations.forEach(function refreshQuarantineAlias(item) {
          if (item.account_id === renameAccount.id) item.account_alias = renamedAlias;
        });
        return Promise.resolve(clone(googleAccounts));
      }
      if (cmd === 'connect_google_account') {
        var connectAccount = googleAccounts.find(function findAccount(item) { return item.id === options.account_id; });
        if (!connectAccount) return Promise.reject(new Error('Google account not found'));
        connectAccount.state = 'connected';
        connectAccount.principal = connectAccount.principal || connectAccount.alias.toLowerCase().replace(/[^a-z0-9]+/g, '.') + '@example.com';
        connectAccount.auth_generation += 1;
        if (connectAccount.calendars.length === 0) connectAccount.calendars.push({
          account_id: connectAccount.id, calendar_id: connectAccount.id + '-primary', name: connectAccount.alias,
          primary: true, access_role: 'owner', writable: true, enabled: true, available: true, route_generation: 1
        });
        refreshSyncContexts();
        return Promise.resolve(clone(googleAccounts));
      }
      if (cmd === 'disconnect_google_account') {
        var disconnectAccount = googleAccounts.find(function findAccount(item) { return item.id === options.account_id; });
        if (!disconnectAccount) return Promise.reject(new Error('Google account not found'));
        disconnectAccount.state = 'disconnected';
        disconnectAccount.auth_generation += 1;
        refreshSyncContexts();
        return Promise.resolve(clone(googleAccounts));
      }
      if (cmd === 'refresh_google_calendars') {
        var refreshAccount = googleAccounts.find(function findAccount(item) { return item.id === options.account_id; });
        if (!refreshAccount || refreshAccount.state !== 'connected') return Promise.reject(new Error('Connect this account before refreshing calendars'));
        refreshAccount.calendars.forEach(function refreshCalendar(item) { item.available = true; item.route_generation += 1; });
        refreshSyncContexts();
        return Promise.resolve(clone(googleAccounts));
      }
      if (cmd === 'set_google_calendar_enabled') {
        var toggleAccount = googleAccounts.find(function findAccount(item) { return item.id === options.account_id; });
        var toggleCalendar = toggleAccount && toggleAccount.calendars.find(function findCalendar(item) { return item.calendar_id === options.calendar_id; });
        if (!toggleCalendar) return Promise.reject(new Error('Google calendar not found'));
        toggleCalendar.enabled = options.enabled === true;
        toggleCalendar.route_generation += 1;
        refreshSyncContexts();
        return Promise.resolve(clone(googleAccounts));
      }
      if (cmd === 'list_quarantined_sync_operations') return Promise.resolve(clone(quarantinedOperations));
      if (cmd === 'review_quarantined_sync_operation') {
        var reviewIndex = quarantinedOperations.findIndex(function findOperation(item) {
          return item.provider === options.provider && item.account_id === options.account_id &&
            item.calendar_id === options.calendar_id && item.operation_id === options.operation_id;
        });
        if (reviewIndex === -1) return Promise.reject(new Error('Quarantined operation not found'));
        quarantinedOperations.splice(reviewIndex, 1);
        return Promise.resolve();
      }
      if (cmd === 'get_event') {
        var requestedEvent = calendarEventById(options.id);
        if (!requestedEvent) return Promise.reject(new Error('Event not found: ' + options.id));
        return Promise.resolve(clone(requestedEvent));
      }
      if (cmd === 'get_event_detail') {
        var detailEvent = calendarEventById(options.id);
        if (!detailEvent) return Promise.reject(new Error('Event not found: ' + options.id));
        var origin = detailEvent.derived_from
          ? tasks.find(function findOrigin(item) { return item.id === detailEvent.derived_from; })
          : null;
        var readOnlyReason = detailEvent.status === 'cancelled' ? 'cancelled'
          : (detailEvent.source !== 'jin' || detailEvent.authority !== 'jin') && !(detailEvent.sync_context && detailEvent.sync_context.writable) ? 'external_authority_or_source'
          : null;
        var canReturn = Boolean(origin && (origin.status === 'todo' || origin.status === 'doing') && !readOnlyReason &&
          !events.some(function otherBlock(item) { return item.id !== detailEvent.id && item.derived_from === origin.id && item.status !== 'cancelled'; }));
        return Promise.resolve(clone({
          event: detailEvent,
          edit_token: eventEditToken(detailEvent),
          capabilities: {
            display_kind: detailEvent.derived_from ? 'time-block' : 'event',
            can_edit: !readOnlyReason,
            can_delete: !readOnlyReason,
            read_only_reason: readOnlyReason,
            can_return_task_to_flexible: canReturn,
            originating_task: origin ? { id: origin.id, title: origin.title, status: origin.status } : null
          }
        }));
      }
      if (cmd === 'preview_recurrence') {
        var previewInput = options.input || {};
        var draft = previewInput.recurrence || {};
        var interval = Math.max(1, Number(draft.interval) || 1);
        var cursor = new Date(String(previewInput.start || NOW) + (previewInput.is_all_day ? 'T12:00:00' : ''));
        var occurrences = [];
        for (var recurrenceIndex = 0; recurrenceIndex < 3; recurrenceIndex += 1) {
          if (draft.frequency === 'monthly' && draft.monthly && draft.monthly.kind === 'nth_weekday') {
            var monthCursor = new Date(cursor);
            monthCursor.setDate(1);
            monthCursor.setMonth(monthCursor.getMonth() + (recurrenceIndex * interval));
            var weekdayIndex = ['su', 'mo', 'tu', 'we', 'th', 'fr', 'sa'].indexOf(draft.monthly.weekday);
            if (Number(draft.monthly.ordinal) === -1) {
              monthCursor.setMonth(monthCursor.getMonth() + 1);
              monthCursor.setDate(0);
              monthCursor.setDate(monthCursor.getDate() - ((monthCursor.getDay() - weekdayIndex + 7) % 7));
            } else {
              monthCursor.setDate(1 + ((weekdayIndex - monthCursor.getDay() + 7) % 7) + ((Number(draft.monthly.ordinal) - 1) * 7));
            }
            occurrences.push(previewInput.is_all_day
              ? monthCursor.getFullYear() + '-' + String(monthCursor.getMonth() + 1).padStart(2, '0') + '-' + String(monthCursor.getDate()).padStart(2, '0')
              : monthCursor.toISOString());
            continue;
          }
          occurrences.push(previewInput.is_all_day
            ? cursor.getFullYear() + '-' + String(cursor.getMonth() + 1).padStart(2, '0') + '-' + String(cursor.getDate()).padStart(2, '0')
            : cursor.toISOString());
          if (draft.frequency === 'daily') cursor.setDate(cursor.getDate() + interval);
          else if (draft.frequency === 'monthly') cursor.setMonth(cursor.getMonth() + interval);
          else if (draft.frequency === 'yearly') cursor.setFullYear(cursor.getFullYear() + interval);
          else cursor.setDate(cursor.getDate() + (7 * interval));
        }
        return Promise.resolve({ recurrence: [], occurrences: occurrences });
      }
      if (cmd === 'create_event') {
        var input = options.input || {};
        try { requireValidEventInput(input); } catch (validationError) { return Promise.reject(validationError); }
        var newEvent = event({
          id: 'fixture-event-' + String(nextEventSequence++).padStart(3, '0'),
          title: String(input.title || 'Untitled'),
          start: String(input.start || NOW),
          end: String(input.end || input.start || NOW),
          is_all_day: input.is_all_day === true,
          location: input.location || null,
          description: input.description || null,
          start_tzid: input.is_all_day === true ? null : (input.tzid || null),
          end_tzid: input.is_all_day === true ? null : (input.tzid || null),
          floating: input.is_all_day !== true && !input.tzid,
        });
        events.push(newEvent);
        fixtures.list_events = events;
        return Promise.resolve(clone(newEvent));
      }
      if (cmd === 'create_routed_event') {
        var routedInput = options.input || {};
        try { requireValidEventInput(routedInput); } catch (routedValidationError) { return Promise.reject(routedValidationError); }
        if (!routedInput.operation_id) return Promise.reject(new Error('operation_id is required'));
        var routedContext = syncContext(routedInput.account_id, routedInput.calendar_id, 'pending');
        if (!routedContext || !routedContext.writable) return Promise.reject(new Error('selected calendar is not writable'));
        var routedEvent = event({
          id: 'fixture-event-' + String(nextEventSequence++).padStart(3, '0'), title: String(routedInput.title || 'Untitled'),
          start: String(routedInput.start || NOW), end: String(routedInput.end || routedInput.start || NOW),
          is_all_day: routedInput.is_all_day === true, location: routedInput.location || null,
          description: routedInput.description || null, start_tzid: routedInput.is_all_day === true ? null : (routedInput.tzid || null),
          end_tzid: routedInput.is_all_day === true ? null : (routedInput.tzid || null),
          floating: routedInput.is_all_day !== true && !routedInput.tzid, sync_context: routedContext
        });
        events.push(routedEvent);
        fixtures.list_events = events;
        return Promise.resolve(clone(routedEvent));
      }
      if (cmd === 'attach_note') {
        var attachKind = options.kind || 'prep-for';
        try {
          return Promise.resolve(clone(attachNoteBacklink(options.note_id, options.target_id, attachKind)));
        } catch (attachError) {
          return Promise.reject(attachError);
        }
      }
      if (cmd === 'link') {
        if (options.edge_type !== 'references') {
          return Promise.reject(new Error('fixture event context only supports references'));
        }
        try {
          return Promise.resolve(clone(linkNoteReference(options.source_id, options.target_id)));
        } catch (linkError) {
          return Promise.reject(linkError);
        }
      }
      if (cmd === 'delete_event') {
        var idx = events.findIndex(function findEvent(item) { return item.id === options.id; });
        if (idx === -1) return Promise.reject(new Error('Event not found: ' + options.id));
        if (!eventIsMutable(events[idx])) return Promise.reject(new Error('event is read-only'));
        events[idx].status = 'cancelled';
        events[idx].sequence += 1;
        events[idx].updated = NOW;
        fixtures.list_events = events;
        return Promise.resolve(clone(events[idx]));
      }
      if (cmd === 'delete_routed_event') {
        var deleteInput = options.input || {};
        var routedDeleteIndex = events.findIndex(function findEvent(item) { return item.id === deleteInput.event_id; });
        if (routedDeleteIndex === -1) return Promise.reject(new Error('Event not found: ' + deleteInput.event_id));
        var routedDeleteEvent = events[routedDeleteIndex];
        if (!routedEventIsMutable(routedDeleteEvent) || !routedDeleteEvent.sync_context) return Promise.reject(new Error('event is read-only'));
        if (routedDeleteEvent.sync_context.account_id !== deleteInput.account_id || routedDeleteEvent.sync_context.calendar_id !== deleteInput.calendar_id) {
          return Promise.reject(new Error('event destination does not match'));
        }
        if (!deleteInput.operation_id) return Promise.reject(new Error('operation_id is required'));
        routedDeleteEvent.status = 'cancelled'; routedDeleteEvent.sequence += 1; routedDeleteEvent.updated = NOW;
        routedDeleteEvent.sync_context.state = 'pending'; fixtures.list_events = events;
        return Promise.resolve(clone(routedDeleteEvent));
      }
      if (cmd === 'edit_event') {
        var editInput = options.input || {};
        var editIndex = events.findIndex(function findEvent(item) { return item.id === editInput.event_id; });
        if (editIndex === -1) return Promise.reject(new Error('Event not found: ' + editInput.event_id));
        if (!eventIsMutable(events[editIndex])) return Promise.reject(new Error('event is read-only'));
        if (!editInput.operation_id) return Promise.reject(new Error('operation_id is required'));
        try { requireValidEventInput(editInput); } catch (validationError) { return Promise.reject(validationError); }
        var editRequest = JSON.stringify(editInput);
        var completedEdit = eventEditOperations[editInput.operation_id];
        if (completedEdit) {
          if (completedEdit.request !== editRequest) return Promise.reject(new Error('operation conflict'));
          return Promise.resolve(clone(completedEdit.result));
        }
        var original = events[editIndex];
        if (editInput.edit_token !== eventEditToken(original)) {
          return Promise.reject({
            code: 4,
            kind: 'sync_conflict',
            message: 'Event changed since it was opened',
            retriable: false,
            details: { type: 'stale_event', event_id: original.id }
          });
        }
        var changed = original.title !== String(editInput.title).trim() || original.start !== String(editInput.start) ||
          original.end !== String(editInput.end) || original.is_all_day !== (editInput.is_all_day === true) ||
          original.start_tzid !== (editInput.is_all_day === true ? null : (editInput.tzid || null)) ||
          original.description !== (editInput.description === undefined ? null : editInput.description) ||
          original.location !== (editInput.location === undefined ? null : editInput.location);
        if (!changed) return Promise.resolve(clone({ event: original, no_op: true }));
        events[editIndex] = Object.assign({}, original, {
          title: String(editInput.title).trim(), start: String(editInput.start), end: String(editInput.end),
          is_all_day: editInput.is_all_day === true,
          start_tzid: editInput.is_all_day === true ? null : (editInput.tzid || null),
          end_tzid: editInput.is_all_day === true ? null : (editInput.tzid || null),
          floating: editInput.is_all_day !== true && !editInput.tzid,
          description: editInput.description === undefined ? null : editInput.description,
          location: editInput.location === undefined ? null : editInput.location,
          sequence: original.sequence + 1, updated: NOW
        });
        syncTodayProjectionEvent(events[editIndex]);
        fixtures.list_events = events;
        var editResult = { event: events[editIndex], no_op: false };
        eventEditOperations[editInput.operation_id] = { request: editRequest, result: clone(editResult) };
        return Promise.resolve(clone(editResult));
      }
      if (cmd === 'edit_routed_event') {
        var routedEditInput = options.input || {};
        var routedEditIndex = events.findIndex(function findEvent(item) { return item.id === routedEditInput.event_id; });
        if (routedEditIndex === -1) return Promise.reject(new Error('Event not found: ' + routedEditInput.event_id));
        var routedOriginal = events[routedEditIndex];
        if (!routedEventIsMutable(routedOriginal) || !routedOriginal.sync_context) return Promise.reject(new Error('event is read-only'));
        if (routedOriginal.sync_context.account_id !== routedEditInput.account_id || routedOriginal.sync_context.calendar_id !== routedEditInput.calendar_id) {
          return Promise.reject(new Error('event destination does not match'));
        }
        if (!routedEditInput.operation_id) return Promise.reject(new Error('operation_id is required'));
        try { requireValidEventInput(routedEditInput); } catch (routedEditValidationError) { return Promise.reject(routedEditValidationError); }
        if (routedEditInput.edit_token !== eventEditToken(routedOriginal)) return Promise.reject({
          code: 4, kind: 'sync_conflict', message: 'Event changed since it was opened', retriable: false,
          details: { type: 'stale_event', event_id: routedOriginal.id }
        });
        events[routedEditIndex] = Object.assign({}, routedOriginal, {
          title: String(routedEditInput.title).trim(), start: String(routedEditInput.start), end: String(routedEditInput.end),
          is_all_day: routedEditInput.is_all_day === true,
          start_tzid: routedEditInput.is_all_day === true ? null : (routedEditInput.tzid || null),
          end_tzid: routedEditInput.is_all_day === true ? null : (routedEditInput.tzid || null),
          floating: routedEditInput.is_all_day !== true && !routedEditInput.tzid,
          description: routedEditInput.description === undefined ? null : routedEditInput.description,
          location: routedEditInput.location === undefined ? null : routedEditInput.location,
          sequence: routedOriginal.sequence + 1, updated: NOW,
          sync_context: Object.assign({}, routedOriginal.sync_context, { state: 'pending' })
        });
        syncTodayProjectionEvent(events[routedEditIndex]);
        fixtures.list_events = events;
        return Promise.resolve(clone(events[routedEditIndex]));
      }
      if (cmd === 'remove_time_block') {
        var removeInput = options.input || {};
        if (!removeInput.operation_id) return Promise.reject(new Error('operation_id is required'));
        var removeIndex = events.findIndex(function findEvent(item) { return item.id === removeInput.event_id; });
        if (removeIndex === -1) return Promise.reject(new Error('Event not found: ' + removeInput.event_id));
        var removeEvent = events[removeIndex];
        if (!removeEvent.derived_from || !eventIsMutable(removeEvent)) return Promise.reject(new Error('event is read-only'));
        var removeTask = tasks.find(function findTask(item) { return item.id === removeEvent.derived_from; }) || null;
        removeEvent.status = 'cancelled';
        removeEvent.sequence += 1;
        removeEvent.updated = NOW;
        if (removeInput.return_to_flexible && removeTask) removeTask.agenda_bucket = 'flexible';
        fixtures.list_events = events;
        return Promise.resolve(clone({ event: removeEvent, originating_task: removeTask }));
      }
      if (cmd === 'promote_task') {
        if (!options.operation_id) return Promise.reject(new Error('operation_id is required'));
        if (promotionOperations[options.operation_id]) {
          var priorPromotion = promotionOperations[options.operation_id];
          if (priorPromotion.derived_from !== options.task_id) return Promise.reject(new Error('operation already belongs to another task'));
          return Promise.resolve(clone(priorPromotion));
        }
        var promotionRoute = null;
        if (options.account_id || options.calendar_id) {
          promotionRoute = syncContext(options.account_id, options.calendar_id, 'pending');
          if (!promotionRoute || !promotionRoute.writable) return Promise.reject(new Error('selected promotion destination is not writable'));
        } else if (options.local_only !== true) {
          var promotionDestinations = googleAccounts.flatMap(function writablePromotionAccounts(account) {
            return account.calendars.filter(function writablePromotionCalendar(calendar) {
              return account.state === 'connected' && calendar.enabled && calendar.available && calendar.writable;
            });
          });
          // The deterministic bridge keeps the historical direct-invoke fixture
          // local when no destination is supplied. Production core/Tauri/CLI
          // reject this ambiguity; browser tests choose an explicit route.
          if (promotionDestinations.length > 1) promotionDestinations = [];
          if (promotionDestinations.length === 1) {
            var promotionAccount = googleAccounts.find(function promotionOwner(account) {
              return account.calendars.some(function sameCalendar(calendar) { return calendar === promotionDestinations[0]; });
            });
            promotionRoute = promotionAccount && syncContext(promotionAccount.id, promotionDestinations[0].calendar_id, 'pending');
          }
        }
        var promotedTask = tasks.find(function findTask(item) { return item.id === options.task_id; });
        if (!promotedTask) return Promise.reject(new Error('Task not found: ' + options.task_id));
        var existingPromotion = events.find(function findPromotion(item) {
          return item.derived_from === options.task_id && item.status !== 'cancelled';
        });
        if (existingPromotion) {
          promotionOperations[options.operation_id] = clone(existingPromotion);
          return Promise.resolve(clone(existingPromotion));
        }
        var slot = options.slot || {};
        var promotedDuration = options.duration_minutes === undefined ? 60 : options.duration_minutes;
        if (!Number.isInteger(promotedDuration) || promotedDuration < 1 || promotedDuration > 1440) {
          return Promise.reject(new Error('Choose a duration of 1–1440 minutes.'));
        }
        var promotedStart = String(slot.when || NOW).slice(0, 19);
        var promotedEndDate = new Date(promotedStart);
        promotedEndDate.setMinutes(promotedEndDate.getMinutes() + promotedDuration);
        var promotedEnd = promotedEndDate.getFullYear() + '-' + String(promotedEndDate.getMonth() + 1).padStart(2, '0') + '-' + String(promotedEndDate.getDate()).padStart(2, '0') + 'T' + String(promotedEndDate.getHours()).padStart(2, '0') + ':' + String(promotedEndDate.getMinutes()).padStart(2, '0') + ':00';
        var promotedEvent = event({
          id: 'promoted-' + options.task_id + '-' + String(options.operation_id).replace(/[^a-z0-9-]/gi, '').toLowerCase(),
          title: promotedTask.title,
          start: promotedStart,
          end: promotedEnd,
          is_all_day: false,
          start_tzid: slot.tzid || null,
          end_tzid: slot.tzid || null,
          floating: !slot.tzid,
          derived_from: options.task_id,
          sync_context: promotionRoute,
        });
        events.push(promotedEvent);
        promotionOperations[options.operation_id] = clone(promotedEvent);
        promotedTask.agenda_bucket = null;
        fixtures.list_events = events;
        return Promise.resolve(clone(promotedEvent));
      }
      if (cmd === 'notification_center_summary') {
        return Promise.resolve(clone(notificationSummary()));
      }
      if (cmd === 'list_notification_items') {
        notificationScenario();
        var listInput = options.input || {};
        var notificationFilter = listInput.filter || 'all';
        var visibleNotifications = notificationItems.filter(function filterNotification(item) {
          var terminal = ['acted', 'superseded', 'dismissed', 'obsolete'].indexOf(item.status) !== -1;
          var deferred = item.visible_after !== null && item.visible_after > NOW;
          if (!invitationNotificationsEnabled && item.kind === 'calendar_invitation') return false;
          if (notificationFilter === 'history') return terminal;
          if (notificationFilter === 'deferred') return deferred && !terminal;
          if (terminal || deferred) return false;
          if (notificationFilter === 'unread') return item.read_at === null;
          if (notificationFilter === 'invitations') return item.kind === 'calendar_invitation';
          if (notificationFilter === 'reminders') return item.kind === 'task_reminder';
          return true;
        });
        return Promise.resolve(clone({
          items: visibleNotifications,
          next_cursor: null,
          snapshot_watermark: NOW,
          partial_errors: notificationPartialErrors.filter(function visibleNotificationError(error) {
            return invitationNotificationsEnabled || error.source_kind !== 'calendar_invitation';
          })
        }));
      }
      if (cmd === 'get_notification_item') {
        var notificationItem = notificationById(options.item_id);
        if (!notificationItem) return Promise.reject(new Error('Notification not found: ' + options.item_id));
        return Promise.resolve(clone(notificationItem));
      }
      if (cmd === 'set_notification_read') {
        try {
          var readMutation = requireNotificationInput(options);
          if (!readMutation.item.capabilities.can_mark_read) throw new Error('Notification read state cannot be changed');
          readMutation.item.read_at = readMutation.input.read ? NOW : null;
          readMutation.item.version += 1;
          readMutation.item.updated_at = NOW;
          return Promise.resolve(clone(readMutation.item));
        } catch (readError) { return Promise.reject(readError); }
      }
      if (cmd === 'defer_notification_item') {
        try {
          var deferMutation = requireNotificationInput(options);
          if (deferMutation.item.status !== 'active' || !deferMutation.item.capabilities.can_defer) throw new Error('Notification cannot be deferred');
          deferMutation.item.visible_after = deferMutation.input.visible_after;
          deferMutation.item.version += 1;
          deferMutation.item.updated_at = NOW;
          return Promise.resolve(clone(deferMutation.item));
        } catch (deferError) { return Promise.reject(deferError); }
      }
      if (cmd === 'dismiss_notification_item') {
        try {
          var dismissMutation = requireNotificationInput(options);
          if (dismissMutation.item.status !== 'active' || !dismissMutation.item.capabilities.can_dismiss) throw new Error('Notification cannot be dismissed');
          dismissMutation.item.status = 'dismissed';
          dismissMutation.item.version += 1;
          dismissMutation.item.updated_at = NOW;
          return Promise.resolve(clone(dismissMutation.item));
        } catch (dismissError) { return Promise.reject(dismissError); }
      }
      if (cmd === 'respond_calendar_invitation') {
        try {
          var responseMutation = requireNotificationInput(options);
          if (responseMutation.item.kind !== 'calendar_invitation' || responseMutation.item.status !== 'active' || !responseMutation.item.capabilities.can_respond) throw new Error('Notification cannot be answered');
          responseMutation.item.status = 'acted';
          responseMutation.item.requested_action = responseMutation.input.response;
          responseMutation.item.action_state = 'succeeded';
          responseMutation.item.provider_response_status = responseMutation.input.response === 'allow' ? 'accepted'
            : responseMutation.input.response === 'maybe' ? 'tentative' : 'declined';
          responseMutation.item.capabilities.can_respond = false;
          responseMutation.item.version += 1;
          responseMutation.item.updated_at = NOW;
          return Promise.resolve(clone(responseMutation.item));
        } catch (responseError) { return Promise.reject(responseError); }
      }
      if (cmd === 'retry_calendar_invitation') {
        try {
          var retryMutation = requireNotificationInput(options);
          if (retryMutation.item.kind !== 'calendar_invitation' || retryMutation.item.status !== 'active' || !retryMutation.item.capabilities.can_respond || !retryMutation.item.action_error || retryMutation.item.action_error.retryable !== true || ['allow', 'maybe', 'refuse'].indexOf(retryMutation.item.requested_action) === -1) throw new Error('Notification cannot be retried');
          retryMutation.item.status = 'action_pending';
          retryMutation.item.action_state = 'queued';
          retryMutation.item.action_error = null;
          retryMutation.item.version += 1;
          retryMutation.item.updated_at = NOW;
          return Promise.resolve(clone(retryMutation.item));
        } catch (retryError) { return Promise.reject(retryError); }
      }
      if (cmd === 'complete_notification_task') {
        try {
          var completeMutation = requireNotificationInput(options);
          if (completeMutation.item.kind !== 'task_reminder' || completeMutation.item.status !== 'active' || !completeMutation.item.capabilities.can_complete_task) throw new Error('Notification cannot be completed');
          var notificationTask = tasks.find(function findNotificationTask(item) { return item.id === completeMutation.item.task_id; });
          if (!notificationTask) throw new Error('Task not found: ' + completeMutation.item.task_id);
          notificationTask.status = 'done';
          notificationTask.completed_at = NOW;
          completeFixtureOccurrence(notificationTask);
          syncTodayProjectionTask(notificationTask); saveFixtureRecurrences();
          completeMutation.item.status = 'acted';
          completeMutation.item.requested_action = 'complete_task';
          completeMutation.item.action_state = 'succeeded';
          completeMutation.item.resolution_origin = 'jin';
          completeMutation.item.version += 1;
          completeMutation.item.updated_at = NOW;
          return Promise.resolve(clone(completeMutation.item));
        } catch (completeError) { return Promise.reject(completeError); }
      }
      if (cmd === 'today_projection') {
        var projection = clone(fixtures.today_projection);
        var todayScenario = fixtureStorageGet('jin.fixture.todayScenario');
        if (todayScenario) {
          if (todayScenario !== 'sparse' && todayScenario !== 'dense') {
            return Promise.reject(new Error('Unsupported Jin today scenario: ' + todayScenario));
          }
          if (todayScenario === 'sparse') {
            projection.agenda.all_day_events = [];
            projection.agenda.timed_events = projection.agenda.timed_events
              .filter(function sparseTimedEvent(event) { return event.id === 'e8'; })
              .map(function sparseOrdinaryEvent(event) {
                return Object.assign({}, event, { originating_task: null, prep_notes: [] });
              });
            projection.attention_tasks = projection.attention_tasks.filter(function sparseAttentionTask(task) {
              return task.id === 't1';
            });
            projection.due_tasks = [];
            projection.flexible_tasks = [];
            projection.active_events = [];
            projection.next_event = null;
          } else {
            projection.agenda.all_day_events.push({
              id: 'fixture-dense-today-all-day', title: 'Dense all-day coordination', start: '2026-08-20', end: '2026-08-21', is_all_day: true,
              start_tzid: null, floating: false, status: 'confirmed', source: 'jin', authority: 'jin', ical_uid: null,
              derived_from: null, recurrence_unexpanded: false, created: NOW, updated: NOW, display_start: 'all-day', originating_task: null, prep_notes: []
            });
            for (var denseIndex = 0; denseIndex < 8; denseIndex += 1) {
              var denseHour = String(13 + denseIndex).padStart(2, '0');
              projection.agenda.timed_events.push({
                id: 'fixture-dense-today-' + denseIndex, title: 'Dense Today event ' + (denseIndex + 1),
                start: '2026-08-20T' + denseHour + ':00:00', end: '2026-08-20T' + denseHour + ':30:00', is_all_day: false,
                start_tzid: null, floating: false, status: 'confirmed', source: 'jin', authority: 'jin', ical_uid: null,
                derived_from: null, recurrence_unexpanded: false, created: NOW, updated: NOW, display_start: denseHour + ':00', originating_task: null, prep_notes: []
              });
            }
          }
        }
        function activeTodayTask(task) {
          var source = tasks.find(function matchingTask(item) { return item.id === task.id; });
          return source && (source.status === 'todo' || source.status === 'doing') && source.deleted_at === null;
        }
        projection.attention_tasks = projection.attention_tasks.filter(activeTodayTask);
        projection.due_tasks = projection.due_tasks.filter(activeTodayTask);
        projection.flexible_tasks = projection.flexible_tasks.filter(activeTodayTask);
        var requestedDate = options.date || projection.current_date;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) return Promise.reject(new Error('invalid date'));
        projection.agenda.date = requestedDate;
        projection.is_current_date = requestedDate === projection.current_date;
        if (!projection.is_current_date) {
          projection.attention_tasks = [];
          projection.flexible_tasks = [];
          projection.active_events = [];
          projection.next_event = null;
          projection.due_tasks = projection.due_tasks.filter(function dueForDate(task) { return task.due === requestedDate; });
          projection.agenda.all_day_events = projection.agenda.all_day_events.filter(function allDayForDate(event) { return event.start <= requestedDate && requestedDate < event.end; });
          projection.agenda.timed_events = projection.agenda.timed_events.filter(function timedForDate(event) { return event.start.slice(0, 10) === requestedDate; });
        }
        var visibility = options.visibility || {};
        var hiddenEventIds = Array.isArray(visibility.hidden_event_ids) ? visibility.hidden_event_ids : [];
        var hiddenCalendars = Array.isArray(visibility.hidden_calendars) ? visibility.hidden_calendars : [];
        function calendarForTodayEvent(event) {
          if (event.sync_context && event.sync_context.provider === 'google') {
            return { provider: 'google', account_id: event.sync_context.account_id, calendar_id: event.sync_context.calendar_id };
          }
          return { provider: String(event.source || 'jin').toLowerCase() };
        }
        function hiddenTodayEvent(event) {
          if (hiddenEventIds.indexOf(event.id) !== -1) return true;
          var membership = calendarForTodayEvent(event);
          return hiddenCalendars.some(function hiddenMembership(exclusion) {
            if (!exclusion || exclusion.provider !== membership.provider) return false;
            if (membership.account_id && membership.calendar_id) {
              return (exclusion.account_id === membership.account_id && exclusion.calendar_id === membership.calendar_id)
                || (!exclusion.account_id && !exclusion.calendar_id);
            }
            return !exclusion.account_id && !exclusion.calendar_id;
          });
        }
        projection.agenda.all_day_events = projection.agenda.all_day_events.filter(function visibleAllDay(event) { return !hiddenTodayEvent(event); });
        projection.agenda.timed_events = projection.agenda.timed_events.filter(function visibleTimed(event) { return !hiddenTodayEvent(event); });
        var visibleEventIds = projection.agenda.all_day_events.concat(projection.agenda.timed_events)
          .map(function visibleId(event) { return event.id; });
        projection.active_events = projection.active_events.filter(function visibleActive(event) { return visibleEventIds.indexOf(event.event_id) !== -1; });
        if (projection.next_event && visibleEventIds.indexOf(projection.next_event.event_id) === -1) projection.next_event = null;
        return Promise.resolve(projection);
      }
      if (cmd === 'notification_status') return Promise.resolve(clone(notificationState));
      if (cmd === 'invitation_notifications_enabled') return Promise.resolve(invitationNotificationsEnabled);
      if (cmd === 'set_invitation_notifications_enabled') {
        invitationNotificationsEnabled = !!options.enabled;
        if (!invitationNotificationsEnabled) {
          notificationItems.forEach(function suppressPendingInvitation(item) {
            if (item.kind === 'calendar_invitation' && (item.native_state === 'pending' || item.native_state === 'failed')) {
              item.native_state = 'suppressed';
            }
          });
        }
        return Promise.resolve();
      }
      if (cmd === 'app_config' || cmd === 'get_config') return Promise.resolve(Object.assign({}, fixtures[cmd], { root_path: activeRoot() }));
      if (cmd === 'request_notification_permission') {
        notificationState = Object.assign({}, notificationState, {
          permission: 'granted', reason: 'macOS allows Jin notifications.', can_request: false
        });
        return Promise.resolve(clone(notificationState));
      }
      if (cmd === 'open_notification_settings') return Promise.resolve();
      if (cmd === 'send_test_notification') return Promise.resolve({
        submitted: true,
        message: 'Test notification submitted to the notification service; banner or delivery is not guaranteed. If no banner appears, check Notification Center or Focus or Do Not Disturb.'
      });
      if (!Object.prototype.hasOwnProperty.call(fixtures, cmd)) {
        return Promise.reject(new Error('Unsupported Jin fixture command: ' + cmd));
      }
      return Promise.resolve(clone(fixtures[cmd]));
    },
    transformCallback: function transformCallback(callback) { return callback; },
    convertFileSrc: function convertFileSrc(source) { return source; }
  };
})();
