# Control and dialog design

## Consequence ladder

Routine and reversible actions keep the owner in flow. A confirmation dialog is
reserved for deletion, discarded work, external side effects, or another action
whose recovery is difficult. Archive remains tied to existing product behavior.
The guide may explain Undo as a pattern only when a real product handler exists.

## Shared dialog anatomy

Use one adaptive dialog family with a warm opaque surface and one restrained
elevation. Its width is content-led and capped near 30rem with viewport insets.
Desktop spacing uses 24px and compact spacing uses 20px. The title is specific,
the body names the consequence in one or two short sentences, and the footer
separates actions through space.

The safer action precedes the confirming action on desktop. Compact layouts may
stack full-width actions. Constructive confirmation uses the primary indigo role.
Destructive confirmation uses the danger role and an action-specific label. The
initial focus lands on the safest meaningful control. Focus stays inside the
modal, Escape cancels when safe, and closing returns focus to the invoker.

This follows the W3C dialog focus contract, Fluent 2 guidance for concise titles
and explicit actions, and Carbon's transactional and danger modal distinction.

- [W3C modal dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)
- [Fluent 2 dialog guidance](https://fluent2.microsoft.design/components/web/react/core/dialog/usage)
- [Carbon modal guidance](https://carbondesignsystem.com/components/modal/usage/)

## Control decisions

The popover reads as an overlay by combining an intentional trigger gap, a bounded
containing block, a single border, and shared popover elevation. Switch correction
is geometric and belongs to the shared primitive. Temporal validation belongs
beneath the whole field group so message length cannot compress the input. The
message supplies a recovery path and a non-color cue. Toolbar More reuses the
accepted command-menu vocabulary instead of presenting navigation-like links.

## Ownership

Shared tokens and primitives remain in their existing token and component owners.
Temporal field structure stays with the existing editor. Product-specific handlers
and payloads do not move. The guide source demonstrates the production contract,
while its stylesheet owns only specimen layout. The generated website is an
output, not a second source of truth.
