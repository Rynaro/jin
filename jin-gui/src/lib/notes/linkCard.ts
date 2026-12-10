import { type NoteLinkPreviewDto } from '../../invoke';
import { resolveSupportedEmbed } from './embedPresentation';

export interface NoteLinkCardFace {
  root: HTMLSpanElement;
  metadata: HTMLSpanElement;
  copy: HTMLSpanElement;
  title: HTMLElement;
  domain: HTMLSpanElement;
  thumbnail: HTMLImageElement;
}

export type NoteLinkPreviewKind = 'map' | 'page';

function hostFor(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Shared compact card face. Preview metadata changes this DOM in-place. */
export function createNoteLinkCardFace(label: string, href: string): NoteLinkCardFace {
  const root = document.createElement('span');
  root.className = 'jin-link-card__face';
  const thumbnail = document.createElement('img');
  thumbnail.className = 'jin-link-card__thumbnail';
  thumbnail.alt = '';
  thumbnail.hidden = true;
  const identity = document.createElement('span');
  identity.className = 'jin-link-card__identity';
  identity.setAttribute('aria-hidden', 'true');
  identity.textContent = '↗';
  const copy = document.createElement('span');
  copy.className = 'jin-link-card__copy';
  const title = document.createElement('strong');
  title.textContent = label || hostFor(href);
  const domain = document.createElement('span');
  domain.textContent = hostFor(href);
  copy.append(title, domain);
  const metadata = document.createElement('span');
  metadata.className = 'jin-link-card__metadata';
  metadata.append(copy);
  root.append(thumbnail, identity, metadata);
  return { root, metadata, copy, title, domain, thumbnail };
}

/** Paints only metadata and a small page thumbnail. Maps stay click-to-load. */
export function hydrateNoteLinkCardFace(face: NoteLinkCardFace, result: NoteLinkPreviewDto, preserveTitle = false): NoteLinkPreviewKind {
  if (!preserveTitle && result.title) face.title.textContent = result.title;
  face.domain.textContent = hostFor(result.resolvedUrl);
  const embed = resolveSupportedEmbed(result.resolvedUrl, typeof window === 'undefined' ? '' : window.location.origin);
  if (!embed && result.imageDataUrl) {
    face.thumbnail.src = result.imageDataUrl;
    face.thumbnail.hidden = false;
    face.root.classList.add('jin-link-card__face--has-thumbnail');
  }
  return embed?.provider === 'maps' ? 'map' : 'page';
}

/** Short and direct Maps links keep a purposeful load affordance before resolution. */
export function looksLikeGoogleMapsLink(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'maps.app.goo.gl'
      || resolveSupportedEmbed(url, typeof window === 'undefined' ? '' : window.location.origin)?.provider === 'maps';
  } catch {
    return false;
  }
}

/** Creates at most one sandboxed Maps frame after a writer deliberately loads it. */
export function ensureNoteLinkCardMap(container: HTMLElement, result: NoteLinkPreviewDto, replace = false): boolean {
  const embed = resolveSupportedEmbed(result.resolvedUrl, typeof window === 'undefined' ? '' : window.location.origin);
  if (embed?.provider !== 'maps') return false;
  const current = container.querySelector<HTMLIFrameElement>('.jin-link-card__map');
  if (current && !replace) return true;
  current?.remove();
  const frame = document.createElement('iframe');
  frame.className = 'jin-link-card__map';
  frame.src = embed.source;
  frame.title = embed.title;
  // A writer already chose Load map, so defer no longer represents intent.
  frame.loading = 'eager';
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups');
  frame.setAttribute('allow', 'fullscreen');
  container.append(frame);
  return true;
}
