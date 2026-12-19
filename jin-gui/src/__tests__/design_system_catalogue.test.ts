import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { components, references } from '../design-system/catalogue';

const guiRoot = join(process.cwd());
const sourceRoots = [join(guiRoot, 'src', 'styles'), join(guiRoot, 'src', 'lib'), join(guiRoot, 'src', 'controllers'), join(guiRoot, 'index.html')];
const tokenSource = readFileSync(join(guiRoot, 'src', 'styles', 'tokens.css'), 'utf8');
const declaredTokens = new Set([...tokenSource.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((match) => match[1]));

function sourceFiles(path: string): string[] {
  if (!existsSync(path)) return [];
  if (!path.endsWith('styles') && !path.endsWith('lib') && !path.endsWith('controllers')) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const next = join(path, entry.name);
    return entry.isDirectory() ? sourceFiles(next) : [next];
  });
}

const productionSource = sourceRoots
  .flatMap(sourceFiles)
  .filter((path) => /\.(css|ts|html)$/.test(path))
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n');

function selectorNeedle(selector: string): string {
  return selector.replace(/^dialog/, '').trim() || 'dialog';
}

describe('Jin design-system catalogue', () => {
  it('documents a code-backed component inventory', () => {
    expect(components.length).toBeGreaterThanOrEqual(23);
    expect(new Set(components.map((component) => component.id)).size).toBe(components.length);

    for (const component of components) {
      expect(component.name).not.toHaveLength(0);
      expect(component.purpose).not.toHaveLength(0);
      expect(component.anatomy.length).toBeGreaterThan(0);
      expect(component.variants.length).toBeGreaterThan(0);
      expect(component.sizes.length).toBeGreaterThan(0);
      expect(component.states.length).toBeGreaterThan(0);
      expect(component.keyboard).not.toHaveLength(0);
      expect(component.responsive).not.toHaveLength(0);
      expect(component.accessibility).not.toHaveLength(0);
      expect(component.useWhen).not.toHaveLength(0);
      expect(component.avoidWhen).not.toHaveLength(0);
      expect(component.testRefs.length).toBeGreaterThan(0);
      expect(component.tokens.length).toBeGreaterThan(0);
      const owner = join(guiRoot, 'src', component.owner);
      expect(existsSync(owner)).toBe(true);
      expect(readFileSync(owner, 'utf8')).toContain(selectorNeedle(component.selector));
      expect(productionSource).toContain(selectorNeedle(component.selector));
      for (const token of component.tokens) expect(declaredTokens.has(token)).toBe(true);
      for (const testRef of component.testRefs) expect(existsSync(join(guiRoot, 'src', testRef))).toBe(true);
    }
  });

  it('records every supplied research source exactly once', () => {
    expect(references).toHaveLength(32);
    expect(new Set(references.map((reference) => reference.name)).size).toBe(32);
    expect(references.every((reference) => /^https:\/\//.test(reference.url))).toBe(true);
    expect(references.every((reference) => reference.lesson.length > 20 && reference.application.length > 20)).toBe(true);
    expect(references.map((reference) => reference.decision)).toContain('Adopt');
    expect(references.map((reference) => reference.decision)).toContain('Adapt');
    expect(references.map((reference) => reference.decision)).toContain('Decline');
  });
});
