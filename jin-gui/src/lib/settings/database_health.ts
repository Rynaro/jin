import type {
  DatabaseCheckState,
  DatabaseHealthReportDto,
  DatabaseStatisticDto,
  DatabaseStoreHealthDto,
} from '../../types/dto';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

export function checkLabel(state: DatabaseCheckState): string {
  switch (state) {
    case 'ok': return 'Healthy';
    case 'attention': return 'Needs attention';
    case 'unavailable': return 'Unavailable';
    case 'notChecked': return 'Not checked';
  }
}

export function storeSummary(store: DatabaseStoreHealthDto): string {
  if (store.presence === 'missing') return 'Not created yet';
  if (store.presence === 'unavailable') return 'Storage details unavailable';
  const journal = store.bytes.wal + store.bytes.shm;
  return journal > 0
    ? `${formatBytes(store.bytes.total)} total · ${formatBytes(journal)} journal`
    : `${formatBytes(store.bytes.total)} total`;
}

const STATISTIC_LABELS: Record<string, string> = {
  pageCount: 'database pages',
  pageSizeBytes: 'page size',
  notes: 'notes',
  tasks: 'tasks',
  events: 'events',
  activeNotifications: 'active notifications',
  pendingNotificationActions: 'pending notification actions',
  scheduledReminders: 'scheduled reminders',
  pendingCalendarOperations: 'pending calendar operations',
};
const SAFE_STATISTIC_IDS = new Set(Object.keys(STATISTIC_LABELS));

export function statisticLabel(statistic: DatabaseStatisticDto): string {
  return STATISTIC_LABELS[statistic.id] ?? statistic.id.replace(/([A-Z])/g, ' $1').toLowerCase();
}

export function statisticCountText(statistic: DatabaseStatisticDto): string {
  const label = statisticLabel(statistic);
  const singular = label.replace(/ies$/, 'y').replace(/s$/, '');
  return `${statistic.value} ${statistic.value === 1 ? singular : label}`;
}

export function reportOverview(report: DatabaseHealthReportDto): {
  status: DatabaseCheckState;
  text: string;
} {
  const present = report.stores.filter(store => store.presence === 'present');
  const checked = present.filter(store => store.check.state !== 'notChecked');
  const missing = report.stores.filter(store => store.presence === 'missing').length;
  const suffix = [
    missing > 0 ? `${missing} not created` : '',
  ].filter(Boolean).join(' · ');
  const withSuffix = (text: string) => suffix ? `${text} · ${suffix}` : text;

  if (present.some(store => store.check.state === 'attention')) return { status: 'attention', text: withSuffix('Needs attention') };
  if (present.some(store => store.check.state === 'unavailable') || report.stores.some(store => store.presence === 'unavailable')) return { status: 'unavailable', text: withSuffix('Partly unavailable') };
  if (checked.length === 0) return { status: 'notChecked', text: withSuffix('Not checked') };
  if (checked.length < present.length) return { status: 'notChecked', text: withSuffix(`${checked.length} checked`) };
  return { status: 'ok', text: withSuffix(`${checked.length} checked · healthy`) };
}

/**
 * A support-friendly report with capacity and check facts only. Paths, SQL
 * details, account IDs, confirmation handles, and record content stay local.
 */
export function databaseHealthReportText(report: DatabaseHealthReportDto, fullCheckCompleted: boolean): string {
  const overview = reportOverview(report);
  const lines = [
    'Jin database health report',
    `Storage mode: ${report.storageMode === 'portable' ? 'Portable storage' : 'Workspace storage'}`,
    `Overall status: ${overview.text}`,
    `${fullCheckCompleted ? 'Full check' : 'Inventory time'}: ${new Date(report.scannedAt).toLocaleString()}`,
    '',
  ];
  for (const store of report.stores) {
    lines.push(`${store.label}: ${checkLabel(store.check.state)}`);
    if (store.presence === 'missing') {
      lines.push('  Status: not created on this device');
      continue;
    }
    if (store.presence === 'unavailable') {
      lines.push('  Storage details: unavailable on this device');
      continue;
    }
    lines.push(`  Storage: ${formatBytes(store.bytes.total)} total (main ${formatBytes(store.bytes.main)}, WAL ${formatBytes(store.bytes.wal)}, SHM ${formatBytes(store.bytes.shm)})`);
    if (store.check.integrityIssueCount !== null) lines.push(`  Integrity issues: ${store.check.integrityIssueCount}`);
    if (store.check.foreignKeyIssueCount !== null) lines.push(`  Foreign-key issues: ${store.check.foreignKeyIssueCount}`);
    for (const statistic of store.statistics.filter(statistic => SAFE_STATISTIC_IDS.has(statistic.id))) {
      lines.push(`  ${statisticLabel(statistic)}: ${statistic.id === 'pageSizeBytes' ? formatBytes(statistic.value) : statistic.value}`);
    }
  }
  return lines.join('\n');
}
