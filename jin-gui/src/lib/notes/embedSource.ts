import { type ManagedImageAlign, type ManagedImageSize } from './imageLayout';
import { formatEmbedTitle, parseEmbedPresentation, resolveSupportedEmbed, type EmbedPresentation, type SupportedEmbed } from './embedPresentation';

export interface EmbedSource {
  indent: string;
  labelSource: string;
  label: string;
  href: string;
  titleDelimiter: 'double' | 'single' | 'parenthesized' | null;
  presentation: EmbedPresentation;
  embed: SupportedEmbed | null;
  mediaKind: 'embed' | 'image';
}

const STANDALONE_LINK = /^(\s*)\[((?:\\.|[^\\\]])+)\]\((https?:\/\/[^\s)]+)(?:\s+(?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)'|\(((?:\\.|[^)])*)\)))?\)\s*$/i;
const STANDALONE_IMAGE = /^(\s*)!\[((?:\\.|[^\\\]])*)\]\((https?:\/\/[^\s)]+)(?:\s+(?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)'|\(((?:\\.|[^)])*)\)))?\)\s*$/i;
const STANDALONE_URL = /^(\s*)(https?:\/\/[^\s]+)\s*$/i;

/** Keep a custom card title literal when Markdown renders the saved label. */
export function escapeMarkdownLinkLabel(label: string): string {
  return label.replace(/[\\\[\]_*`]/g, '\\$&');
}

export function unescapeMarkdownLinkLabel(label: string): string {
  return label.replace(/\\([\\\[\]_*`])/g, '$1');
}

/** CM-safe standalone Markdown link parser used for occurrence-local rewrites. */
export function parseStandaloneLinkSource(line: string, pageOrigin = ''): EmbedSource | null {
  const image = STANDALONE_IMAGE.exec(line);
  const match = image ? null : STANDALONE_LINK.exec(line);
  const bare = match ? null : STANDALONE_URL.exec(line);
  if (!image && !match && !bare) return null;
  if (bare) return null;
  const href = image?.[3] ?? match![3];
  const titleSource = image?.[4] ?? image?.[5] ?? image?.[6] ?? match?.[4] ?? match?.[5] ?? match?.[6] ?? '';
  const presentation = parseEmbedPresentation(titleSource);
  const embed = resolveSupportedEmbed(href, pageOrigin);
  const labelSource = image?.[2] ?? match?.[2] ?? href;
  const label = unescapeMarkdownLinkLabel(labelSource);
  return {
    indent: image?.[1] ?? match![1],
    labelSource,
    label,
    href,
    titleDelimiter: (image ?? match) ? ((image ?? match)![4] !== undefined ? 'double' : (image ?? match)![5] !== undefined ? 'single' : (image ?? match)![6] !== undefined ? 'parenthesized' : null) : null,
    presentation, embed,
    mediaKind: image ? 'image' : 'embed',
  };
}

/** CM-safe whole-line parser restricted to app-owned terminal card metadata. */
export function parseEmbedSource(line: string, pageOrigin = ''): EmbedSource | null {
  const source = parseStandaloneLinkSource(line, pageOrigin);
  if (!source) return null;
  if (!source.embed && source.mediaKind !== 'image') return null;
  // Provider URLs stay ordinary text until the writer explicitly promotes the
  // occurrence. This prevents paste from silently replacing note prose with a
  // media block.
  if (source.mediaKind === 'embed' && source.label !== source.href && !source.presentation.hasCard) return null;
  return source;
}

/** Updates only terminal directives, retaining the authored URL and label. */
export function formatEmbedSource(source: EmbedSource, layout: { size: ManagedImageSize; align: ManagedImageAlign }, options: { label?: string; customTitle?: boolean; preserveLayout?: boolean } = {}): string {
  const labelSource = options.label === undefined
    ? source.labelSource
    : escapeMarkdownLinkLabel(options.label);
  const presentation = { ...source.presentation, hasCustomTitle: options.customTitle ?? source.presentation.hasCustomTitle };
  const title = formatEmbedTitle(presentation, layout, options.preserveLayout ? presentation.hasLayout : true);
  const marker = source.mediaKind === 'image' ? '!' : '';
  if (source.titleDelimiter === 'single') return `${source.indent}${marker}[${labelSource}](${source.href} '${title}')`;
  if (source.titleDelimiter === 'parenthesized') return `${source.indent}${marker}[${labelSource}](${source.href} (${title}))`;
  const encoded = source.titleDelimiter === 'double' ? title : title.replace(/[\\"]/g, '\\$&');
  return `${source.indent}${marker}[${labelSource}](${source.href} "${encoded}")`;
}
