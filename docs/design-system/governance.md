# Governance

## Authority

`tokens.css` owns raw adaptive colors, type, geometry, and material values.
Shared component behavior belongs in the shared styles and typed catalogue.
Route styles own intrinsic workflow geometry. `a11y.css` owns cross-surface
preference fallbacks. The [visual-language dossier](../visual-language/README.md)
is the authority for product application and its accepted visual character.

## A change checklist

1. Name the affected component or product pattern.
2. Find its selector, owner, tokens, and tests in the catalogue.
3. Add a semantic token only when no existing role expresses the distinction.
4. Keep raw colors in `tokens.css` and behavior state in real DOM state.
5. Protect focus, keyboard behavior, labels, payloads, selection, drafts, and
   provider semantics.
6. Test the feature and the adaptive or preference seam affected.
7. Check the owning cascade, adjacent surface, and `git diff --check`.

## Required evidence

Shared changes require token and component-contract tests, CSS lint, relevant
behavior tests, and `visual:selftest`. Responsive work checks 320, 390, 760,
960, and 1440 pixels as relevant. It also checks normal and 160% text, light and
dark appearance, forced colors or increased contrast, reduced transparency,
reduced motion, keyboard interaction, and viewport containment.

The browser fixture proves deterministic DOM behavior and layout. It does not
approve native macOS rendering, tap ergonomics, or motion feel. Persisted visual
references are changed only after owner review.

## Deprecation

First migrate all real call sites and strengthen the replacement contract. Then
remove the old selector and its tests in the same reviewed change. Do not leave
two competing primitive authorities or a final override that hides the earlier
rule.

## Notes Content versions

Changes to authored Markdown presentation use the Notes Content contract. A
breaking hierarchy, rendering, or syntax-support change increments its version,
records a compatibility review, updates the public and exhaustive renderer
specimens, pins the applicable token signature, and receives mode-parity
evidence for edit, read, and history. Do not version individual stored notes
for a presentation-only change.

## Review questions

- Does this make a real state easier to see, understand, or act on?
- Is the component still native and truthful in its semantics?
- Is the primary action local, named, and reachable at large text?
- Does the owner stylesheet contain the rule?
- Did the change preserve Jin's warm continuous workspace instead of adding a
  generic card treatment?
