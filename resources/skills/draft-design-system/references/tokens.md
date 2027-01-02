# tokens.json: the format, contrast, dark theme

## Format

Groups inside groups; a token is an object with `$value`. `$type` stands on the token or on a group above it.
`$description` is free text. A value in braces points to another token.

```json
{
  "raw": { "color": { "$type": "color",
    "deep": { "$value": "#0b4f5c", "$description": "Brand. Guideline, page 4" } } },
  "color": { "$type": "color",
    "action": { "$value": "{raw.color.deep}" } },
  "shadow": { "$type": "shadow",
    "raised": { "$value": "0 2px 8px {color.shadow}" } }
}
```

The CSS name is the path with hyphens: `color.action` becomes `--color-action`, and it stays a pointer:
`var(--raw-color-deep)`. Names are made of `a-z`, `0-9` and single hyphens.

| `$type` | `$value` |
|---|---|
| `color` | `"#0b4f5c"`, `"#0b4f5c80"`, `"rgb(11 79 92)"`, `"hsl(190 79% 20%)"`, `"oklch(0.39 0.07 213)"` |
| `dimension` | text with a unit: `"1rem"`, `"0"`, `"clamp(1rem, 2vw, 2rem)"` |
| `fontFamily` | a list ending with a generic family: `["Brand Sans", "Arial", "sans-serif"]` |
| `fontWeight` | `400` |
| `number` | `1.5`, for instance a line height |
| `duration` | `"120ms"` |
| `cubicBezier` | `[0.2, 0, 0, 1]` |
| `shadow` | a CSS shadow as text, `"none"` when the brand has none |
| `string` | any other plain CSS value |

The layout follows the idea of the Design Tokens Community Group's format (`$value`, `$type`, `{alias}`). Values are
plain CSS text here; newer versions of that format write colours and lengths as objects. So do not call the file
conformant, and convert it when a tool asks for those.

If the brand already has tokens (CSS variables, a theme file), keep its names where they say what something is for,
and write in README.md which old name became which new one.

## Names by meaning

Take the ones you need: `surface`, `surface-quiet`, `surface-raised`; `text`, `text-quiet`, `text-link`,
`text-error`, `text-success`; `action`, `action-hover`, `on-action`; `accent`, `on-accent`; `border-field`,
`border-quiet`; `focus`; `shadow`. `on-x` is the colour of words on `x`. The check expects every token that begins
with `color.text` or `color.on` in at least one contrast pair.

## Contrast pairs

```json
"$extensions": { "contrast": [
  { "text": "color.text", "on": "color.surface", "use": "running text" },
  { "text": "color.border-field", "on": "color.surface", "min": 3, "use": "edge of a field" },
  { "text": "color.text", "on": "color.veil", "over": "color.surface", "use": "text on a see-through panel" }
] }
```

- `min` is 4.5 when it is left out. Use 3 only for large text, icons, field borders and focus rings, and say so in
  `use`. Use 7 where the person wants level AAA for text.
- `over` names the opaque colour below a see-through ground.
- Think of every state: words on a button under the pointer, hints on a quiet panel, the focus ring on each ground
  it can stand on. WCAG makes an exception for controls that are not available, for logos and for pure decoration;
  a readable disabled label is still kinder.
- Text on photographs cannot be measured this way. Put a solid or nearly solid ground under it and measure that.
- Colour alone must not carry a meaning: an error also has words or a sign.

How the ratio is made: each channel, as a number c from 0 to 1, becomes c / 12.92 up to 0.04045 and
((c + 0.055) / 1.055)^2.4 above; L = 0.2126 R + 0.7152 G + 0.0722 B; ratio = (lighter L + 0.05) / (darker L + 0.05).
4.49 is not 4.5.

## Dark theme

Only the tokens by meaning change; `raw` holds both sets of colours. Write the changes under `dark`, with the same
path:

```json
"dark": { "color": { "surface": { "$value": "{raw.color.night}" }, "text": { "$value": "{raw.color.ice}" } } }
```

`tokens.mjs` then writes two blocks: `:root[data-theme="dark"]` for a switch on the page, and one for people whose
system is set to dark. `data-theme="light"` on `<html>` keeps a page light. All contrast pairs are measured in both
themes. Do not simply turn the colours round: strong brand colours often need a lighter step for words on dark, and
the logo needs a version that the brand allows on dark ground.

`dark` is the only further theme these scripts know; any other group becomes ordinary tokens. For a high-contrast look or
a second brand make a second folder with its own `tokens.json`, set `min` to 7 for the text of a high-contrast one, and
say in both README.md files how the two belong together.

## tokens.css by hand

Without the script, write one `:root { ... }` block with every token, `color-scheme: light` in it, and the two dark
blocks if there are any. Pointers stay pointers (`var(--...)`).
