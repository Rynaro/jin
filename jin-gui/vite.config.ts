import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const temporalTemplateId = 'virtual:jin-temporal-editor-template';
const resolvedTemporalTemplateId = `\0${temporalTemplateId}`;

function productionFragment(source: string, expression: RegExp, name: string): string {
  const match = source.match(expression);
  if (!match) throw new Error(`Could not extract the production ${name} template.`);
  return match[0];
}

// https://vitejs.dev/config/
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        app: resolve(import.meta.dirname, 'index.html'),
        'design-system': resolve(import.meta.dirname, 'design-system.html'),
      },
    },
  },
  plugins: [{
    name: 'jin-deterministic-fixture-cache-bust',
    transformIndexHtml(html) {
      return html.replace(
        '/tools/tauri-fixture-init.js',
        '/tools/tauri-fixture-init.js?v=notification-center-v1',
      );
    },
  }, {
    // The guide mounts the production TemporalEditor rather than a copied
    // facsimile. Keep its build input deliberately narrow: the two templates
    // below are the only DOM fragments the guide needs from index.html.
    name: 'jin-production-temporal-editor-template',
    resolveId(id) { return id === temporalTemplateId ? resolvedTemporalTemplateId : null; },
    load(id) {
      if (id !== resolvedTemporalTemplateId) return null;
      const html = readFileSync(resolve(import.meta.dirname, 'index.html'), 'utf8');
      const calendar = productionFragment(html, /<template id="tmpl-calendar">[\s\S]*?<\/template>/, 'calendar');
      const dialog = productionFragment(html, /<dialog[^>]*id="jin-due-date-dialog"[^>]*>[\s\S]*?<\/dialog>/, 'due-date dialog');
      return `export const calendarTemplate = ${JSON.stringify(calendar)};\nexport const temporalEditorDialogTemplate = ${JSON.stringify(dialog)};`;
    },
  }],
  // jin-gui uses Tauri — the dev server binds to a non-default port
  // (matches tauri.conf.json devUrl).
  server: {
    port: 1420,
    strictPort: true,
    host: '127.0.0.1',
  },
  // Vite uses '/' normally; Tauri uses the custom protocol in production.
  base: './',
  // Test config (vitest).
  test: {
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
    globals: false,
  },
});
