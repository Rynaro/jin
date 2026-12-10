import { resolveNoteLinkPreview, type NoteLinkPreviewDto } from '../../invoke';
import type { EditorView } from '@codemirror/view';

const CACHE_KEY = 'jin.notes.link-previews.v1';
const MAX_ENTRIES = 24;
const MAX_SERIALIZED_BYTES = 1_200_000;
const MAX_DATA_URL_BYTES = 420_000;

type CachedPreview = NoteLinkPreviewDto & { cachedAt: number };
const inFlight = new Map<string, Promise<NoteLinkPreviewDto>>();
const requestedCards = new WeakMap<EditorView, { from: number; href: string }>();

function validPreview(value: unknown): value is CachedPreview {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<CachedPreview>;
  if (typeof candidate.resolvedUrl !== 'string' || !/^https?:\/\//i.test(candidate.resolvedUrl)) return false;
  if (candidate.title !== null && (typeof candidate.title !== 'string' || candidate.title.length > 320)) return false;
  if (candidate.imageDataUrl !== null && (typeof candidate.imageDataUrl !== 'string'
    || candidate.imageDataUrl.length > MAX_DATA_URL_BYTES
    || !/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(candidate.imageDataUrl))) return false;
  return typeof candidate.cachedAt === 'number' && Number.isFinite(candidate.cachedAt);
}

function readCache(): Record<string, CachedPreview> {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(Object.entries(parsed).filter(([url, preview]) => /^https?:\/\//i.test(url) && validPreview(preview)));
  } catch {
    return {};
  }
}

function writeCache(entries: Record<string, CachedPreview>): void {
  const newest = Object.entries(entries)
    .sort(([, left], [, right]) => right.cachedAt - left.cachedAt)
    .slice(0, MAX_ENTRIES);
  while (newest.length) {
    const serialized = JSON.stringify(Object.fromEntries(newest));
    if (serialized.length > MAX_SERIALIZED_BYTES) {
      newest.pop();
      continue;
    }
    try {
      localStorage.setItem(CACHE_KEY, serialized);
      return;
    } catch {
      newest.pop();
    }
  }
  try { localStorage.removeItem(CACHE_KEY); } catch { /* previews remain optional */ }
}

/** Reuses a bounded local result for the original Markdown destination. */
export function loadNoteLinkPreview(url: string): Promise<NoteLinkPreviewDto> {
  const cached = readCache()[url];
  if (cached) return Promise.resolve(cached);
  const existing = inFlight.get(url);
  if (existing) return existing;
  const request = resolveNoteLinkPreview(url).then(result => {
    const entries = readCache();
    const cacheable: NoteLinkPreviewDto = {
      title: typeof result.title === 'string' && result.title.length <= 320 ? result.title : null,
      imageDataUrl: typeof result.imageDataUrl === 'string' && result.imageDataUrl.length <= MAX_DATA_URL_BYTES
        && /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(result.imageDataUrl) ? result.imageDataUrl : null,
      resolvedUrl: /^https?:\/\//i.test(result.resolvedUrl) ? result.resolvedUrl : url,
    };
    entries[url] = { ...cacheable, cachedAt: Date.now() };
    writeCache(entries);
    return result;
  }).finally(() => inFlight.delete(url));
  inFlight.set(url, request);
  return request;
}

/** Returns a persisted preview without starting a network request. */
export function cachedNoteLinkPreview(url: string): NoteLinkPreviewDto | null {
  return readCache()[url] ?? null;
}

/** Marks a writer-initiated promotion for exactly one newly mounted card. */
export function requestNextCardPreview(view: EditorView, from: number, href: string): void {
  const request = { from, href };
  requestedCards.set(view, request);
  // A decoration is mounted during the transaction synchronously. Clear any
  // unmatched request after that transaction so duplicate destinations or a
  // failed promotion cannot leak into a later card.
  queueMicrotask(() => {
    if (requestedCards.get(view) === request) requestedCards.delete(view);
  });
}

/** Card renderers consume this only after an explicit promotion action. */
export function consumeRequestedCardPreview(view: EditorView, from: number, href: string): boolean {
  const request = requestedCards.get(view);
  if (!request || request.from !== from || request.href !== href) return false;
  requestedCards.delete(view);
  return true;
}
