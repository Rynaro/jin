/**
 * Canonical presentation metadata for locally managed note images. The
 * directive lives in the Markdown image title, preserving the asset URL and
 * any authored title that preceded it.
 */
export type ManagedImageSize = 'small' | 'medium' | 'large';
export type ManagedImageAlign = 'left' | 'right' | 'block';

export interface ManagedImageSource {
  indent: string;
  altSource: string;
  hash: string;
  label: string;
  authoredTitle: string;
  authoredTitleSource: string;
  titleDelimiter: 'double' | 'single' | 'parenthesized' | null;
  hasLayout: boolean;
  size: ManagedImageSize;
  align: ManagedImageAlign;
}

const MANAGED_IMAGE_LINE = /^(\s*)!\[((?:\\.|[^\]])*)\]\(jin-asset:\/\/sha256\/([a-f0-9]{64})(?:\s+(?:\"((?:\\.|[^\"])*)\"|'((?:\\.|[^'])*)'|\(((?:\\.|[^)])*)\)))?\s*\)\s*$/;
const IMAGE_LAYOUT_TITLE = /(?:^|\s+\|\s+)jin-image:size=(small|medium|large);align=(left|right|block)$/;

export function parseImagePresentation(title: string): Pick<ManagedImageSource, 'authoredTitle' | 'hasLayout' | 'size' | 'align'> {
  const layout = IMAGE_LAYOUT_TITLE.exec(title);
  return {
    authoredTitle: layout ? title.slice(0, layout.index).trimEnd() : title,
    hasLayout: layout !== null,
    size: (layout?.[1] as ManagedImageSize | undefined) ?? 'large',
    align: (layout?.[2] as ManagedImageAlign | undefined) ?? 'block',
  };
}

export function parseManagedImageSource(line: string): ManagedImageSource | null {
  const match = MANAGED_IMAGE_LINE.exec(line);
  if (!match) return null;
  const originalTitle = match[4] ?? match[5] ?? match[6] ?? '';
  const presentation = parseImagePresentation(originalTitle);
  return {
    indent: match[1],
    altSource: match[2],
    hash: match[3],
    label: match[2].replace(/\\([\\\]])/g, '$1'),
    ...presentation,
    authoredTitle: presentation.authoredTitle.replace(/\\([\\"'])/g, '$1'),
    authoredTitleSource: presentation.authoredTitle,
    titleDelimiter: match[4] !== undefined ? 'double' : match[5] !== undefined ? 'single' : match[6] !== undefined ? 'parenthesized' : null,
  };
}

export function formatManagedImageSource(image: ManagedImageSource, layout: Pick<ManagedImageSource, 'size' | 'align'>): string {
  const directive = `jin-image:size=${layout.size};align=${layout.align}`;
  const title = image.authoredTitleSource ? `${image.authoredTitleSource} | ${directive}` : directive;
  if (image.titleDelimiter === 'single') return `${image.indent}![${image.altSource}](jin-asset://sha256/${image.hash} '${title}')`;
  if (image.titleDelimiter === 'parenthesized') return `${image.indent}![${image.altSource}](jin-asset://sha256/${image.hash} (${title}))`;
  const escapedTitle = image.titleDelimiter === 'double' ? title : title.replace(/[\\"]/g, '\\$&');
  return `${image.indent}![${image.altSource}](jin-asset://sha256/${image.hash} \"${escapedTitle}\")`;
}
