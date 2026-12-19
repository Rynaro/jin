# Research matrix

This matrix records the supplied references and the narrow decision Jin takes
from each. “Adopt” means the rule fits Jin directly. “Adapt” means the rule is
useful once it fits Jin's platform and product character. “Decline” means the
resource remains useful for discovery but is not a design authority. The typed
version is exported from
[`catalogue.ts`](../../jin-gui/src/design-system/catalogue.ts).

| Reference | Useful principle | Decision | Jin application |
| --- | --- | --- | --- |
| [Fluent 2](https://fluent2.microsoft.design/components/web/react/core/toolbar/usage/) | Group frequent commands and label overflow. | Adopt | Preserve primary tools and use bounded More menus. |
| [Material 3](https://developer.android.com/codelabs/adaptive-material-guidance) | Adapt to available window space. | Adopt | Use compact, medium, and expanded workspace behavior. |
| [Carbon](https://carbondesignsystem.com/elements/typography/overview/) | Type scale creates operational hierarchy. | Adapt | Keep system UI scale and Notes-only literary prose. |
| [Primer](https://primer.style/product/ui-patterns/empty-states/) | Empty space needs an explanation and next action. | Adopt | Use truthful list and workspace empty states. |
| [Polaris](https://shopify.dev/docs/apps/build/customer-accounts/migrate-to-web-components/page) | Page heading holds route actions. | Adapt | Use compact Jin route headers over continuous surfaces. |
| [Atlassian](https://atlassian.design/foundations/tokens/) | Tokens link visual intent and code. | Adopt | Keep semantic CSS variables as the source of truth. |
| [Spectrum](https://spectrum.adobe.com/page/color-system/) | Semantic and categorical color differ. | Adopt | Separate brand, Capture, today, status, and danger. |
| [Apple HIG](https://developer.apple.com/design/human-interface-guidelines/typography) | Type and icons must scale. | Adopt | Use rem Dynamic Type and coarse targets. |
| [Cloudscape](https://cloudscape.design/patterns/general/user-feedback/) | Feedback scope follows need and urgency. | Adapt | Choose inline status, callout, dialog, or notification deliberately. |
| [Gestalt](https://github.com/pinterest/gestalt/blob/master/packages/gestalt/src/Icon.tsx) | Decorative icons need no name, controls do. | Adopt | Keep named icon buttons and hidden decorative SVGs. |
| [PatternFly](https://www.patternfly.org/components/empty-state/design-guidelines/) | Empty-state scale follows context. | Adapt | Support list and full-workspace empty states. |
| [Lightning](https://developer.salesforce.com/docs/platform/lwc/guide/create-components-css-slds1-slds2.html) | Styling hooks stabilize evolution. | Adapt | Use CSS custom properties as semantic seams. |
| [GOV.UK](https://design-system.service.gov.uk/components/error-message/) | Errors name correction and field relationship. | Adopt | Connect specific errors to labelled fields. |
| [USWDS](https://designsystem.digital.gov/design-tokens/spacing-units/) | Limited spacing units improve consistency. | Adopt | Use Jin's 4 and 8 point scale. |
| [GOLD](https://gold.designsystemau.org/templates/form) | Labels and hints precede entry. | Adopt | Keep label, help, and recovery adjacent to fields. |
| [shadcn/ui](https://ui.shadcn.com/docs) | Owned source supports composition. | Adapt | Keep source-owned CSS and contracts, not a dependency. |
| [Radix](https://www.radix-ui.com/primitives/docs/components/dialog) | Modal content makes background inert and returns focus. | Adopt | Use native dialog behavior with viewport bounds. |
| [React Aria](https://react-spectrum.adobe.com/react-aria/usePress.html) | Press should work across input methods. | Adopt | Preserve native keyboard and pointer activation. |
| [Ant Design](https://ant.design/docs/spec/data-display/) | Data order follows importance and association. | Adopt | Put item identity before metadata and rare actions. |
| [Mantine](https://mantine.dev/styles/styles-api/) | Named anatomy makes styles inspectable. | Adapt | Catalogue parts, owners, and selectors. |
| [Chakra UI](https://chakra-ui.com/docs/theming/semantic-tokens) | Semantic roles can change with conditions. | Adopt | Adapt tokens for light and dark appearance. |
| [MUI](https://mui.com/material-ui/customization/breakpoints/) | Shared breakpoint vocabulary aids layout. | Adapt | Document behavior modes while routes own intrinsic seams. |
| [HeroUI](https://www.heroui.com/docs/components/button) | Interaction state is explicit. | Adapt | Document pressed, disabled, and truthful pending states. |
| [Ariakit](https://ariakit.com/components/composite) | Composite controls use roving focus. | Adopt | Use it only for genuine composite toolbars. |
| [Ark UI](https://ark-ui.com/docs/guides/styling) | Part and state names make behavior reviewable. | Adapt | Record selector anatomy and state hooks. |
| [Base UI](https://base-ui.com/react/handbook/composition) | One host preserves native semantics. | Adopt | Keep real links, buttons, inputs, and controls. |
| [Web Awesome](https://webawesome.com/docs/components/button/) | Buttons and links have different intent. | Adopt | Use buttons for operations and links for destinations. |
| [Elastic UI](https://eui.elastic.co/docs/components/tables/) | Data views need fitting structure. | Adapt | Use lists, boards, and grids by workflow. |
| [Vuetify](https://next.vuetifyjs.com/en/features/display-and-platform/) | One display vocabulary coordinates adaptation. | Adapt | Document Jin modes without a runtime framework. |
| [eBay MIND](https://ebay.gitbook.io/mindpatterns/disclosure) | Reveal content only when needed. | Adopt | Keep explicit More and subtask disclosure state. |
| [Component Gallery](https://component.gallery/design-systems/) | Compare systems by components, guidance, and accessibility. | Adapt | Use it for research comparison only. |
| [DesignSystems.one](https://www.designsystems.one/design-systems) | Broad catalogues support discovery. | Decline | Discover references, then make Jin-specific decisions. |

## Synthesis

The corporate systems reinforce semantic foundations, mature component
guidance, accessibility, and governed implementation. Government systems add
plain content, form recovery, and dependable accessibility. Community systems
contribute composition, native semantics, and clear component anatomy. Jin
adopts those capabilities while declining a generic visual shell or a framework
migration. Its differentiation remains the warm continuous workspace, restrained
identity, editorial Notes voice, and truthful time-aware workflows.
