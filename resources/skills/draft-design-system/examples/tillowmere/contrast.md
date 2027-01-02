# Contrast

Measured from tokens.json with the contrast formula of WCAG 2.2 (relative luminance, sRGB).
Ratios are cut after two decimals, never rounded up. Written by tokens.mjs; do not edit by hand.

| Text or mark | On | Ratio | Needed | Result | Used for |
|---|---|---|---|---|---|
| color.text | color.surface | 16.05:1 | 4.5:1 | pass | running text |
| color.text | color.surface-quiet | 14.32:1 | 4.5:1 | pass | text on quiet panels |
| color.text-quiet | color.surface | 6.63:1 | 4.5:1 | pass | hints and captions |
| color.text-quiet | color.surface-quiet | 5.92:1 | 4.5:1 | pass | hints on quiet panels |
| color.text-link | color.surface | 9.18:1 | 4.5:1 | pass | links |
| color.text-error | color.surface | 7.36:1 | 4.5:1 | pass | error messages |
| color.on-action | color.action | 9.18:1 | 4.5:1 | pass | button label |
| color.on-action | color.action-hover | 13.73:1 | 4.5:1 | pass | button label under the pointer |
| color.on-accent | color.accent | 5.27:1 | 4.5:1 | pass | notices on orange |
| color.accent | color.surface | 3.04:1 | 3:1 | pass | icons and marks, never words |
| color.border-field | color.surface | 4.14:1 | 3:1 | pass | edge of a field |
| color.focus | color.surface | 9.18:1 | 3:1 | pass | focus ring |
| color.focus | color.surface-quiet | 8.19:1 | 3:1 | pass | focus ring on quiet panels |

Needed: 4.5:1 for text, 3:1 for large text (24 px and up, or bold from 18.66 px) and for icons,
field borders and focus rings (criteria 1.4.3 and 1.4.11).
