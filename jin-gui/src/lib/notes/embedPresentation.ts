/**
 * Safe provider recognition and app-owned presentation metadata for standalone
 * Notes embeds. This stays dependency-free so the editor and renderer agree.
 */
import type { ManagedImageAlign, ManagedImageSize } from './imageLayout';

export type EmbedProvider = 'youtube' | 'maps';

export interface SupportedEmbed {
  provider: EmbedProvider;
  title: string;
  source: string;
}

export interface EmbedPresentation {
  authoredTitle: string;
  authoredTitleSource: string;
  hasCard: boolean;
  hasCustomTitle: boolean;
  hasLayout: boolean;
  size: ManagedImageSize;
  align: ManagedImageAlign;
}

const TERMINAL_DIRECTIVES = /(?:^|\s+\|\s+)jin-card(?:\s+\|\s+jin-title)?(?:\s+\|\s+jin-embed:size=(small|medium|large);align=(left|right|block))?$/;

/** Recognize only the terminal app-owned directive series. */
export function parseEmbedPresentation(titleSource: string): EmbedPresentation {
  const terminal = TERMINAL_DIRECTIVES.exec(titleSource);
  const authoredTitleSource = terminal ? titleSource.slice(0, terminal.index).trimEnd() : titleSource;
  return {
    authoredTitle: authoredTitleSource.replace(/\\([\\"'])/g, '$1'),
    authoredTitleSource,
    hasCard: terminal !== null,
    hasCustomTitle: terminal?.[0].includes('jin-title') ?? false,
    hasLayout: terminal?.[1] !== undefined,
    size: (terminal?.[1] as ManagedImageSize | undefined) ?? 'large',
    align: (terminal?.[2] as ManagedImageAlign | undefined) ?? 'block',
  };
}

export function formatEmbedTitle(presentation: EmbedPresentation, layout: Pick<EmbedPresentation, 'size' | 'align'>, includeLayout = true): string {
  return [presentation.authoredTitleSource, 'jin-card', presentation.hasCustomTitle ? 'jin-title' : '', includeLayout ? `jin-embed:size=${layout.size};align=${layout.align}` : '']
    .filter(Boolean)
    .join(' | ');
}

/** Return a provider frame URL only for Jin's existing supported http(s) paths. */
export function resolveSupportedEmbed(raw: string, pageOrigin = ''): SupportedEmbed | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const origin = /^https?:\/\//i.test(pageOrigin) ? pageOrigin : 'https://dev.jin.gui';
  const youtube = (id: string): SupportedEmbed => ({ provider: 'youtube', title: 'YouTube video', source: `https://www.youtube-nocookie.com/embed/${id}?rel=0&origin=${encodeURIComponent(origin)}` });
  if (host === 'youtu.be') {
    const id = url.pathname.slice(1).split('/')[0];
    if (/^[A-Za-z0-9_-]{6,}$/.test(id)) return youtube(id);
  }
  if (host === 'youtube.com' || host === 'm.youtube.com') {
    const id = url.pathname.startsWith('/embed/') ? url.pathname.slice('/embed/'.length).split('/')[0] : url.searchParams.get('v');
    if (id && /^[A-Za-z0-9_-]{6,}$/.test(id)) return youtube(id);
  }
  if (!/^(?:(?:www|maps)\.)?google\.(?:com|[a-z]{2}|(?:co|com)\.[a-z]{2})$/.test(host) || !url.pathname.startsWith('/maps')) return null;
  if (url.pathname.startsWith('/maps/embed') && url.searchParams.has('pb')) return { provider: 'maps', title: 'Google Maps location', source: url.href };
  const place = url.pathname.match(/\/maps\/place\/([^/]+)/)?.[1];
  const coordinates = url.pathname.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  let decodedPlace = '';
  if (place) { try { decodedPlace = decodeURIComponent(place.replace(/\+/g, ' ')); } catch { return null; } }
  const cid = url.searchParams.get('cid');
  if (cid && /^\d{1,32}$/.test(cid)) return { provider: 'maps', title: 'Google Maps location', source: `https://www.google.com/maps?cid=${encodeURIComponent(cid)}&output=embed` };
  // Direct place shares often include both a human name and an exact map pin.
  // Prefer the pin when no explicit search query was authored.
  const query = url.searchParams.get('q') || url.searchParams.get('query') || (coordinates ? `${coordinates[1]},${coordinates[2]}` : '') || decodedPlace;
  return query && query.length <= 512 ? { provider: 'maps', title: 'Google Maps location', source: `https://www.google.com/maps?q=${encodeURIComponent(query)}&output=embed` } : null;
}
