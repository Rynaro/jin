/**
 * Minimal, inert presentation for provider event descriptions.
 *
 * This parser deliberately creates fresh DOM nodes from a tiny allowlist. It
 * never parses markup into a browser document and never copies source
 * attributes, URLs, styles, or nodes. Provider descriptions remain source text
 * for editing and storage.
 */

const MAX_SOURCE_LENGTH = 128_000;
const MAX_TEXT_LENGTH = 64_000;
const MAX_NODES = 2_000;
const MAX_DEPTH = 32;
const MAX_TAG_LENGTH = 2_048;

const FORMATTING_TAGS = new Set(['p', 'br', 'strong', 'b', 'em', 'i', 'ul', 'ol', 'li']);
const WRAPPER_TAGS = new Set(['html', 'body', 'div', 'span', 'font', 'center', 'section', 'article']);
const UNSAFE_SUBTREE_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'noscript',
  'audio', 'video', 'picture', 'canvas', 'form', 'button', 'select', 'textarea',
  'details', 'dialog', 'applet', 'frame', 'frameset', 'portal', 'slot',
]);
const UNSAFE_VOID_TAGS = new Set(['img', 'source', 'track', 'link', 'meta', 'base', 'area', 'param', 'input']);
const INERT_TEXT_TAGS = new Set(['a', 'abbr', 'cite', 'code', 'label', 'small', 'sub', 'sup', 'u']);
const KNOWN_TAGS = new Set([...FORMATTING_TAGS, ...WRAPPER_TAGS, ...UNSAFE_SUBTREE_TAGS, ...UNSAFE_VOID_TAGS, ...INERT_TEXT_TAGS]);

type Frame = { name: string; parent: HTMLElement | DocumentFragment };
type ParsedTag = { raw: string; name: string; closing: boolean; selfClosing: boolean };

function decodeEntities(value: string): string {
  return value.replace(/&(?:#(x[0-9a-f]+|\d+)|([a-z]+));/gi, (whole, numeric: string | undefined, named: string | undefined) => {
    if (numeric) {
      const codePoint = numeric[0].toLowerCase() === 'x'
        ? Number.parseInt(numeric.slice(1), 16)
        : Number.parseInt(numeric, 10);
      if (Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff)) {
        return String.fromCodePoint(codePoint);
      }
      return whole;
    }
    switch (named?.toLowerCase()) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      case 'nbsp': return '\u00a0';
      case 'ndash': return '–';
      case 'mdash': return '—';
      default: return whole;
    }
  });
}

function readTag(source: string, start: number): ParsedTag | null {
  if (source.startsWith('<!--', start)) {
    const close = source.indexOf('-->', start + 4);
    return close < 0 ? { raw: source.slice(start), name: 'comment', closing: false, selfClosing: true }
      : { raw: source.slice(start, close + 3), name: 'comment', closing: false, selfClosing: true };
  }
  let quote = '';
  const limit = Math.min(source.length, start + MAX_TAG_LENGTH);
  for (let index = start + 1; index < limit; index += 1) {
    const char = source[index];
    // A second opener cannot be part of a valid tag. This keeps a run of
    // malformed delimiters from repeatedly scanning the remaining source.
    if (char === '<') return null;
    if (quote) {
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (char !== '>') continue;
    const raw = source.slice(start, index + 1);
    const match = raw.match(/^<\s*(\/)?\s*([A-Za-z][A-Za-z0-9:-]*)\b[^>]*>$/);
    if (!match) return null;
    return { raw, name: match[2].toLowerCase(), closing: Boolean(match[1]), selfClosing: /\/\s*>$/.test(raw) };
  }
  return null;
}

function descriptionElement(tag: string): HTMLElement | null {
  switch (tag) {
    case 'p': return document.createElement('p');
    // Calendar providers commonly use divs as prose blocks. Present readable
    // content as Jin paragraphs without retaining the provider div itself.
    case 'div': return document.createElement('p');
    case 'strong':
    case 'b': return document.createElement('strong');
    case 'em':
    case 'i': return document.createElement('em');
    case 'ul':
    case 'ol':
    case 'li': return document.createElement(tag);
    default: return null;
  }
}

/**
 * Produces a fresh, inert description fragment from simple provider markup.
 * It is intentionally a presentation helper, never a general HTML sanitizer.
 */
export function renderSafeEventDescription(source: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const input = source.slice(0, MAX_SOURCE_LENGTH);
  const recognizedDocument = hasSimpleEventDescriptionMarkup(input);
  const stack: Frame[] = [{ name: 'root', parent: fragment }];
  const suppressed: string[] = [];
  let index = 0;
  let nodes = 0;
  let textLength = 0;

  const current = (): HTMLElement | DocumentFragment => stack.at(-1)?.parent ?? fragment;
  const appendText = (raw: string): void => {
    if (suppressed.length || !raw || textLength >= MAX_TEXT_LENGTH) return;
    const value = decodeEntities(raw).slice(0, MAX_TEXT_LENGTH - textLength);
    if (!value) return;
    current().appendChild(document.createTextNode(value));
    textLength += value.length;
    nodes += 1;
  };
  const closeTo = (name: string): void => {
    for (let position = stack.length - 1; position > 0; position -= 1) {
      const frame = stack[position];
      stack.pop();
      if (frame.name === name) break;
    }
  };

  while (index < input.length && nodes < MAX_NODES) {
    const next = input.indexOf('<', index);
    if (next < 0) { appendText(input.slice(index)); break; }
    appendText(input.slice(index, next));
    const tag = readTag(input, next);
    if (!tag) {
      let literalEnd = next + 1;
      while (input[literalEnd] === '<') literalEnd += 1;
      appendText(input.slice(next, literalEnd));
      index = literalEnd;
      continue;
    }
    index = next + tag.raw.length;
    if (tag.name === 'comment' || tag.raw.startsWith('<!')) continue;

    if (suppressed.length) {
      if (tag.closing && tag.name === suppressed.at(-1)) suppressed.pop();
      else if (!tag.closing && UNSAFE_SUBTREE_TAGS.has(tag.name) && !tag.selfClosing) suppressed.push(tag.name);
      continue;
    }
    // A hyphenated element name is a custom element by definition. Keep an
    // ordinary literal such as "<Jane>" readable, while dropping a custom
    // element and everything it encloses so it cannot masquerade as content.
    if (!KNOWN_TAGS.has(tag.name)) {
      if (tag.name.includes('-')) {
        if (!tag.closing && !tag.selfClosing) suppressed.push(tag.name);
        continue;
      }
      // In a provider document, unfamiliar non-custom elements are inert
      // wrappers. Keep their readable text without retaining their markup.
      if (recognizedDocument) {
        if (tag.closing) closeTo(tag.name);
        else if (!tag.selfClosing && stack.length < MAX_DEPTH) stack.push({ name: tag.name, parent: current() });
        continue;
      }
      appendText(tag.raw);
      continue;
    }
    if (UNSAFE_VOID_TAGS.has(tag.name)) continue;
    if (UNSAFE_SUBTREE_TAGS.has(tag.name)) {
      if (!tag.closing && !tag.selfClosing) suppressed.push(tag.name);
      continue;
    }
    if (tag.closing) { closeTo(tag.name); continue; }
    if (tag.name === 'br') { current().appendChild(document.createElement('br')); nodes += 1; continue; }
    if (tag.selfClosing) continue;
    if (stack.length >= MAX_DEPTH) continue;
    // Treat provider divs as prose blocks. Nested div wrappers share the same
    // generated paragraph, while a real p closes its enclosing div block.
    if (tag.name === 'p' && stack.at(-1)?.name === 'div') closeTo('div');
    if (tag.name === 'div' && stack.at(-1)?.name === 'div') {
      stack.push({ name: tag.name, parent: current() });
      continue;
    }
    const child = descriptionElement(tag.name);
    if (child) {
      const className = tag.name === 'b' ? 'strong'
        : tag.name === 'i' ? 'emphasis'
          : tag.name === 'div' ? 'paragraph' : tag.name;
      child.classList.add('event-rich-description__' + className);
      current().appendChild(child);
      stack.push({ name: tag.name, parent: child });
      nodes += 1;
    } else {
      stack.push({ name: tag.name, parent: current() });
    }
  }
  return fragment;
}

/** True when source contains a tag whose presentation the safe renderer knows. */
export function hasSimpleEventDescriptionMarkup(source: string): boolean {
  return /<\s*\/?\s*(?:p|br|strong|b|em|i|ul|ol|li|html|body|div|span|font|center|section|article|a)\b/i.test(source);
}
