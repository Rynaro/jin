import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { adaptiveWorkspaceContracts } from '../design-system/adaptive_contracts';

const tokens = readFileSync(fileURLToPath(new URL('../styles/tokens.css', import.meta.url)), 'utf8');
const declaredTokens = new Set([...tokens.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((match) => match[1]));
const styles = (owner: string) => readFileSync(fileURLToPath(new URL(`../${owner}`, import.meta.url)), 'utf8');
const source = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');

function escaped(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function ruleUsesToken(css: string, selector: string, token: string): boolean {
  return [...css.matchAll(new RegExp(`${escaped(selector)}\\s*\\{([^}]*)\\}`, 'gs'))]
    .some((match) => match[1].includes(`var(${token})`));
}

describe('design system contracts', () => {
  it('keeps the shared component vocabulary complete and token-backed', () => {
    expect(Object.keys(adaptiveWorkspaceContracts.components)).toEqual([
      'routeHeader', 'toolbar', 'actionGroup', 'button', 'iconButton', 'field', 'fieldGroup', 'temporalEditor',
      'segmented', 'row', 'badge', 'status', 'callout', 'emptyState', 'disclosureMenu', 'popover',
      'dialog', 'navigation',
    ]);
    for (const contract of Object.values(adaptiveWorkspaceContracts.components)) {
      expect(contract.states).toContain('default');
      expect(declaredTokens.has(contract.token)).toBe(true);
      expect(styles(contract.owner)).toContain(contract.selector);
    }
    expect(adaptiveWorkspaceContracts.components.button.states).toContain('focus-visible');
    expect(adaptiveWorkspaceContracts.components.segmented.states).toContain('selected');
    expect(adaptiveWorkspaceContracts.components.callout.states).toContain('danger');
    expect(adaptiveWorkspaceContracts.components.disclosureMenu.states).toContain('open');
  });

  it('keeps motion and adaptive behavior as closed, reviewable choices', () => {
    expect(adaptiveWorkspaceContracts.shell.modes).toEqual(['compact', 'medium', 'expanded']);
    expect(adaptiveWorkspaceContracts.motion.allowed).toEqual(['orientation', 'feedback', 'continuity']);
    expect(adaptiveWorkspaceContracts.motion.reduced).toBe('none');
    expect(adaptiveWorkspaceContracts.motion.bindings).toEqual(['prefers-reduced-motion', 'data-reduce-motion']);
    expect(adaptiveWorkspaceContracts.navigation.medium).toContain('Today, Tasks, Notes, Calendar');
  });

  it('binds named workspace motion to the real drawer and inspector states', () => {
    for (const binding of Object.values(adaptiveWorkspaceContracts.motion.transitions)) {
      const owner = styles(binding.owner);
      expect(declaredTokens.has(binding.enter)).toBe(true);
      expect(declaredTokens.has(binding.exit)).toBe(true);
      expect(ruleUsesToken(owner, binding.closed, binding.exit)).toBe(true);
      expect(ruleUsesToken(owner, binding.open, binding.enter)).toBe(true);
    }
  });

  it('keeps drawer dismissal and focus restoration in the controller contract', () => {
    const drawer = adaptiveWorkspaceContracts.motion.keyboard.drawer;
    const controller = source(drawer.controller);
    expect(controller).toContain(drawer.focusReturn);
    expect(controller).toContain("event.key === 'Escape'");
    expect(controller).toContain('backdropClick');
  });

  it('keeps reduced motion instant at the shared accessibility authority', () => {
    const a11y = styles('styles/a11y.css');
    expect(a11y).toMatch(/transition-duration:\s*0s\s*!important/);
    expect(a11y).toMatch(/transition-delay:\s*0s\s*!important/);
  });

  it('keeps feedback choices truthful and local to the action when possible', () => {
    expect(adaptiveWorkspaceContracts.feedback.local).toContain('inline status');
    expect(adaptiveWorkspaceContracts.feedback.destructive).toContain('separate');
  });
});
