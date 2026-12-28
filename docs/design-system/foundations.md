# Foundations

## Identity and color

Jin's canvas is warm, continuous, and adaptive. `--workspace-canvas` holds the
working field. `--workspace-chrome` supports navigation and transient chrome.
`--workspace-context` can create a modest context layer without turning the
screen into stacked cards. Use `--separator` to organize work without drawing
heavy boxes around it.

`--accent` and `--accent-text` express focus, selection, linked action, and
informative status. `--action-primary-fill` supports white text on a small
primary action. `--capture-vermilion` belongs to Capture and the seal. Calendar
today and destructive or error feedback remain their own semantic roles. Never
reuse a single red to mean all four.

Raw colors live only in `jin-gui/src/styles/tokens.css`. Components use semantic
roles, which allow light and dark appearance to remain coherent.

## Typography and content

The working UI uses `--font-text`, with a 17px body baseline and rem-based type
tokens. Route headings use `--workspace-route-title-*`. Use a title to establish
place, a short subtitle for current context, and ordinary text for instructions.
Avoid vague action labels such as “Continue” when “Add event” or “Create note”
can name the result.

`--notes-prose-font` is reserved for a Note's title, headings, and authored
prose. Navigation, metadata, controls, notes lists, settings, and technical
values stay in the system UI typeface. Larger text must reflow. It must never
clip a title, strand an action, or turn the entire document into a second scroll
region.

The [Notes Content contract](notes-content.md) owns this authored surface across
edit, read, and history. It is versioned independently from stored Markdown.

### Type roles

| Role | Token | Size / line height at 100% | Use |
| --- | --- | --- | --- |
| Large title | `--text-large-title-*` | 34 / 41px | rare major display context |
| Route title | `--workspace-route-title-*` | 32px / 1.18 | Today, Tasks, Notes, Calendar, Notifications, Settings |
| Title 1 | `--text-title1-*` | 28 / 34px | local primary heading |
| Title 2 | `--text-title2-*` | 22 / 28px | section heading |
| Headline | `--text-headline-*` | 17 / 22px | task, event, note, notification identity |
| Body | `--text-body-*` | 17 / 22px | working copy and control label |
| Callout | `--text-callout-*` | 16 / 21px | instructions and explanatory detail |
| Subheadline | `--text-subheadline-*` | 15 / 20px | row metadata and secondary controls |
| Footnote | `--text-footnote-*` | 13 / 18px | supporting metadata and field messages |
| Caption | `--text-caption1-*` | 12 / 16px | compact labels and quiet supporting data |
| Notes prose | `--notes-prose-*` | 18px / 1.7 | authored document text only |

The table describes the 100% root scale. The dynamic type multiplier is applied
to rem values at runtime. Do not compensate for large text by shrinking only one
surface or reducing its hit target.

### Copy examples

| Situation | Prefer | Avoid |
| --- | --- | --- |
| Primary event action | `Add event` / `Adicionar evento` | `Continue` / `Continuar` |
| Saved result | `Saved` / `Salvo` | `Success` / `Sucesso` |
| Failed field | `Enter a date after today.` / `Informe uma data depois de hoje.` | `Invalid input` / `Entrada inválida` |
| Partial sync | `Google Calendar could not be checked. Other notifications are available.` / `Não foi possível verificar o Google Agenda. As outras notificações continuam disponíveis.` | `Something went wrong` / `Algo deu errado` |
| Destructive action | `Delete note` / `Excluir nota` | `Remove` / `Remover` |

Copy names the object, outcome, and recovery path. It stays in the person's
language and relies on the locale layer for dates, times, and timezone labels.

## Spacing, shape, and material

Jin's spacing scale is 4px and 8px based. Prefer `--space-half`, `--space-1`,
`--space-2`, `--space-3`, and `--space-4` before reaching for a literal value.
Controls use `--radius-sm` or `--radius-md`. A radius identifies an interactive
surface or transient boundary. It does not convert every content section into a
card.

Use elevation only for a dialog, popover, or other layer that sits above work.
`--dialog-elevation` and `--workspace-edge-shadow` express that relationship.
In reduced-transparency mode, transient layers become solid and remain distinct.

### Semantic color roles

| Role | Light value | Dark value | Meaning |
| --- | --- | --- | --- |
| Canvas | `--workspace-canvas` `#f7f4ee` | `#24272b` | continuous working field |
| Chrome | `--workspace-chrome` `#fcfbf8` | canvas alias | navigation and transient structure |
| Text | `--label` `#25262b` | adaptive token | primary readable ink |
| Secondary text | `--label-secondary` `#706e68` | adaptive token | supporting copy without loss of legibility |
| Interactive indigo | `--accent` `#2d4775` | adaptive token | focus, selection, linked action |
| Primary fill | `--action-primary-fill` `#2d4775` | adaptive token | small filled primary action |
| Capture and seal | `--capture-vermilion` `#bf4d3c` | `#f08a72` | Capture and brand identity |
| Calendar today | `--calendar-today` `#b44639` | adaptive token | current calendar date only |
| Error text | `--feedback-danger-text` `#b42318` | adaptive token | a real failed or destructive condition |

Values named “adaptive token” are intentionally resolved by `tokens.css` for
appearance. Use the role, not its literal color. A selected item also retains a
stroke, label, check, position, or another non-color cue.

### Spacing and shape

| Token | Value | Typical use |
| --- | --- | --- |
| `--space-half` | 4px | the sole subdivision, icon and text adjustment |
| `--space-1` | 8px | related controls and compact metadata |
| `--space-2` | 16px | field padding, local groups, row rhythm |
| `--space-3` | 24px | route blocks and dialog body spacing |
| `--space-4` | 32px | section separation |
| `--space-6` | 48px | spacious section or empty-state separation |
| `--radius-xs` / `--radius-sm` | 4px / 8px | small chips and normal controls |
| `--radius-md` / `--radius-lg` | 10px / 12px | fields, popovers, and defined transient surfaces |

Nested elements reduce their radius relative to the parent. Capsule radius is
reserved for a control that is genuinely pill-shaped.

## Iconography and motion

Icons clarify a familiar action, category, or state. Decorative icons are hidden
from assistive technology. An icon-only button has an accessible name. Pair an
icon with text for unfamiliar, destructive, consequential, or ambiguous actions.

Jin permits motion for orientation, feedback, and continuity. It does not use
motion as decoration. `--workspace-enter-transition` and
`--workspace-exit-transition` distinguish an arriving layer from a leaving one.
When `prefers-reduced-motion` or `data-reduce-motion="1"` is active,
transitions complete instantly and the static state remains readable.

| Token | Value | Boundary |
| --- | --- | --- |
| `--duration-fast` | 150ms | press and micro-feedback |
| `--duration-base` | 180ms | ordinary surface continuity |
| `--duration-slow` | 260ms | spatial navigation only when it helps orientation |
| `--duration-xslow` | 500ms | exceptional, never routine control feedback |
| `--workspace-enter-transition` | base plus decelerate | entering layer |
| `--workspace-exit-transition` | fast plus accelerate | leaving layer |

Motion never postpones access to focus, status, or completion feedback.

## Adaptive windows

Jin responds to available space rather than device names.

| Mode | Window | Behavior |
| --- | --- | --- |
| Compact | Below 760px or accessibility-driven | Bottom navigation exposes core destinations. A drawer holds utilities and route context. Detail replaces the list with Back. |
| Medium | 760–959px | A direct rail remains. One working pane stays primary and an inspector may overlay. |
| Expanded | 960px and wider | Sidebar or rail persists. List-detail can coexist when both measures remain readable. |

These modes do not authorize a feature to discard its own geometry. Calendar's
intrinsic grid can scroll inside a focusable region. Notes retains its reading
measure. Boards retain their column logic. The document itself must not acquire
horizontal overflow at 320px.

## Accessibility and time

Respect `data-appearance`, `data-text-scale`, `data-increase-contrast`,
`data-reduce-transparency`, and `data-reduce-motion` on the root. Use semantic
HTML before ARIA. Keep focus visible with `--workspace-focus-ring`, and ensure
Escape, dismissal, and focus return are part of the contract for transient UI.

Forced colors must retain a visible boundary, focus ring, selected state, and
control state. Use a 44px target for coarse pointer contexts through
`--coarse-hit-target`. Use locale formatting and actual display timezones. Do
not hard-code a date, derive event time in the browser, or replace a timezone
with a guessed one.

### Feedback fallback rules

| Result | Minimum visible treatment | Focus and recovery |
| --- | --- | --- |
| Success | explicit saved or completed text plus a semantic icon or placement | do not steal focus, keep the result near the operation |
| Partial result | what succeeded, what could not complete, and what remains usable | preserve current work and expose the next recovery action |
| Error | specific failed object or field, correction or retry path | focus the field only for validation, otherwise leave focus stable |
| Pending | truthful in-progress label and static reduced-motion representation | disable only the action that cannot safely repeat |

Use `role="status"` for non-urgent asynchronous updates and `role="alert"`
only when a person needs immediate attention. Color supplements words, icon,
shape, and control state.
