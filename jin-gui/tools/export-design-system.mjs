/** Export the built design-system guide as one file://-safe HTML document. */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const GUI_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(GUI_ROOT, 'dist');
const destination = join(GUI_ROOT, '..', '.artifacts', 'design-system');
const sourceHtml = join(source, 'design-system.html');

const mimeFor = (path) => ({
  '.avif': 'image/avif', '.gif': 'image/gif', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.woff': 'font/woff', '.woff2': 'font/woff2',
}[extname(path).toLowerCase()] ?? 'application/octet-stream');

const dataUrl = async (path) => `data:${mimeFor(path)};base64,${(await readFile(path)).toString('base64')}`;

const inlineCss = async (css, baseDirectory) => {
  const matches = [...css.matchAll(/url\((['"]?)([^'"()]+)\1\)/g)];
  let result = css;
  for (const match of matches) {
    const reference = match[2];
    if (/^(?:data:|https?:|#|%23)/i.test(reference)) continue;
    result = result.replace(match[0], `url("${await dataUrl(join(baseDirectory, reference))}")`);
  }
  return result;
};

await stat(sourceHtml).catch(() => { throw new Error('dist/design-system.html is missing. Build Jin GUI before export.'); });
const html = await readFile(sourceHtml, 'utf8');
const cssReferences = [...html.matchAll(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g)].map((match) => match[1]);
const scriptReferences = [...html.matchAll(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/g)].map((match) => match[1]);

const styles = await Promise.all(cssReferences.map(async (reference) => {
  const file = join(source, reference);
  return `<style>${await inlineCss(await readFile(file, 'utf8'), dirname(file))}</style>`;
}));
const scripts = await Promise.all(scriptReferences.map((reference) => readFile(join(source, reference), 'utf8')));
const logo = await dataUrl(join(source, 'jin-logo.png'));
const landscape = await dataUrl(join(source, 'jin-landscape.webp'));
const program = scripts
  .join('\n')
  .replace(/import["']\.\/main-[^"']+\.js["'];?\s*/, '')
  .replaceAll('/jin-logo.png', logo)
  .replaceAll('/jin-landscape.webp', landscape);

const standalone = html
  .replace(/\s*<script type="module"[^>]*src="[^"]+"[^>]*><\/script>/g, '')
  .replace(/\s*<link rel="modulepreload"[^>]*>/g, '')
  .replace(/\s*<link rel="stylesheet"[^>]*>/g, '')
  .replace('</head>', `\n    ${styles.join('\n    ')}\n  </head>`)
  .replace('</body>', `\n    <script type="module">${program}</script>\n  </body>`);

await mkdir(destination, { recursive: true });
const output = join(destination, 'design-system.html');
await writeFile(output, standalone);
console.log(`Self-contained design system export written to ${output}`);
