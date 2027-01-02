# Tillowmere Seeds: brand book

First draft. Tillowmere Seeds is a made-up company; this folder is an example of a finished design
system. Open `index.html` to see it all. `tokens.json` holds the values, `tokens.css` the same for web pages,
[contrast.md](contrast.md) the measured contrast.

## Where it comes from

| Source | What it gave | Standing |
|---|---|---|
| logos/tillowmere-mark.svg, from the brand | pine (a dark blue-green), marigold (an orange), white | brand |
| Label guide, PDF, 2 pages, from the brand | the same two colours, the name of the typeface, the 24 px minimum size of the mark | brand |
| Texts of six seed packets | the voice | brand |

## Logo

- `logos/tillowmere-mark.svg` is a copy of the brand's file. Use it on white or on mist (`--color-surface`, `--color-surface-quiet`).
- At least 24 px wide (label guide, page 2). Free space around it: a quarter of its width (assumed).
- Do not redraw, recolour, stretch or tilt it, and do not put it on a photograph.

## Colour

- Pine leads: buttons, links, the focus ring.
- Marigold is for one thing per view that must not be missed: a notice, a mark. Words on it are soil, never
  white: white on marigold has only 3.04:1. Orange words on white fail for the same reason.
- There is no dark theme. The brand has none, and none was asked for.

## Type

The seed packets use the typeface Tillowmere Label. Its licence is not among the files, so the font is **not** in this
folder. Where it is installed it is used; elsewhere Segoe UI, Helvetica Neue or Arial takes its place. Body text
is 1rem with a line height of 1.5.

## Space, shape, motion

Distances come from the five `--space-` steps. Controls have small corners, panels larger ones, and only things
that float above the page have a shadow. Movement is short (120 ms) and is switched off for people who ask their
system for less motion.

## Voice

Dry, exact, a little old-fashioned. Depth, distance and month come before any praise.

- Good: "Sow 2 cm deep from late April, a hand apart. Ready in ten weeks."
- Not so: "Get ready for your dream garden!"
- Months are written out, lengths in centimetres. The name of a variety stands in single quotes.

## Components

[Button](components/button.html) and [text field](components/field.html), each with its states. They need
`tokens.css` and `base.css`.

## Assumed in this draft

Not found in the brand's material and open to change: every raw colour marked "Assumed" in `tokens.json`, the type
sizes, spacing, corners, the shadow, motion, the free space around the logo, and the look of both components.

## Open questions

- Is there a white version of the mark for dark grounds? None was among the files, and none was made.
- May the font Tillowmere Label be used on web pages? Please send the licence.
- Does the brand have icons of its own? None were among the files, and none were made.
