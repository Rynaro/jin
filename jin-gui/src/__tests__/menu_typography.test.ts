import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

describe('compact scope and navigation typography', () => {
  const sidebar = read('../styles/sidebar.css');
  const navigation = read('../styles/navigation.css');
  const settings = read('../styles/settings.css');

  it('keeps compact scope controls quieter than the navigation list they reveal', () => {
    expect(sidebar).toMatch(/\.jin-page-context-trigger:not\(\[hidden\]\) \{[\s\S]*?background: transparent;[\s\S]*?color: var\(--label-secondary\);/);
    expect(sidebar).toMatch(/\.jin-page-context-trigger\[aria-expanded='true'\] > \.jin-chevron \{ --jin-chevron-angle: 180deg; \}/);
  });

  it('keeps navigation rows readable at the shared list scale', () => {
    expect(navigation).toMatch(/\.jin-navigation-row \{[\s\S]*?font-size: var\(--text-subheadline-size\);[\s\S]*?font-weight: 400;[\s\S]*?line-height: var\(--text-subheadline-line\);/);
    expect(navigation).toMatch(/\.jin-navigation-row\[aria-current="page"\][\s\S]*?font-weight: 600;/);
  });

  it('gives the compact Settings scope enough separation from its title', () => {
    expect(settings).toMatch(/\.jin-shell\[data-nav-presentation='desktop'\]\[data-nav-visible='false'\] \.settings-pane__title-row \{[\s\S]*?column-gap: var\(--space-1\);[\s\S]*?row-gap: var\(--space-half\);/);
  });

  it('keeps compact scope and Settings rows at a coarse-pointer target', () => {
    expect(sidebar).toMatch(/@media \(pointer: coarse\) \{[\s\S]*?\.jin-shell\[data-nav-presentation='desktop'\]\[data-nav-visible='false'\] \.jin-page-context-trigger:not\(\[hidden\]\) \{[\s\S]*?min-block-size: var\(--coarse-hit-target\);/);
    expect(settings).toMatch(/@media \(pointer: coarse\), \(max-width: 720px\) \{[\s\S]*?\.settings-nav__item \{ min-block-size: var\(--coarse-hit-target\); \}/);
  });
});
