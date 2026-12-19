/** Regression guards for the desktop and medium icon-rail contract. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

describe('collapsed sidebar rail', () => {
  const sidebar = read('../styles/sidebar.css');
  const notifications = read('../styles/notifications.css');

  it('uses the shell datasets for compact badges instead of the retired sidebar class', () => {
    expect(sidebar).not.toContain('.jin-sidebar.is-collapsed');
    expect(notifications).not.toContain('.jin-sidebar.is-collapsed');
    expect(sidebar).toContain("[data-nav-presentation='desktop'][data-nav-visible='false']");
    expect(sidebar).toContain("[data-adaptive-nav='medium'][data-nav-visible='false']");
    expect(notifications).toContain("[data-adaptive-nav='medium'][data-nav-visible='false']");
  });

  it('keeps compact rail controls intentional, centred, and label-free visually', () => {
    expect(sidebar).toMatch(/data-nav-presentation='desktop'\]\[data-nav-visible='false'\][\s\S]*?\.jin-sidebar-utility \{[\s\S]*?justify-content: center;[\s\S]*?inline-size: 40px;/);
    expect(sidebar).toMatch(/data-nav-presentation='desktop'\]\[data-nav-visible='false'\][\s\S]*?\.jin-navigation-label \{ display: none; \}/);
    expect(sidebar).toMatch(/data-nav-presentation='desktop'\]\[data-nav-visible='false'\][\s\S]*?\.jin-sidebar-utility__label \{[\s\S]*?clip: rect\(0, 0, 0, 0\);/);
    expect(sidebar).toMatch(/data-adaptive-nav='medium'\]\[data-nav-presentation='desktop'\]\[data-nav-visible='false'\][\s\S]*?\.jin-sidebar-utility \{ justify-content: center; inline-size: 44px; min-inline-size: 44px; block-size: 44px; min-block-size: 44px;/);
    expect(sidebar).toContain('.jin-sidebar-utilities > .jin-navigation-list {\n    display: flex;\n    flex-direction: column;\n    align-items: center;');
    expect(sidebar).toMatch(/data-nav-presentation='desktop'\]\[data-nav-visible='false'\][\s\S]*?\.jin-sidebar-utilities \{[\s\S]*?padding: var\(--space-1\) 0;/);
    expect(sidebar).toMatch(/data-adaptive-nav='medium'[\s\S]*?> \.jin-sidebar \.jin-nav \{ padding-inline: 0; \}[\s\S]*?\.jin-sidebar-utilities \{[\s\S]*?padding: var\(--space-1\) 0 var\(--space-2\);/);
  });
});
