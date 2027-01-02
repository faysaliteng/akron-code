---
name: tillowmere-design-system
description: "Use when making anything people see for Tillowmere Seeds: a page, a screen, a sign, a slide, a picture or a text."
---

# Tillowmere Seeds: how things look and sound

The folder with all files is `.akron/skills/tillowmere-design-system/` in the project, or
`.autobot/skills/tillowmere-design-system/` in the home folder when it was added for every project.

1. Read `README.md` in that folder: the rules, the voice, and which values are only assumed.
2. On a web page load `tokens.css`, then `base.css`, then the style sheet of each component from `components/`.
   Use the meaning-based names (`--color-action`), not the raw ones (`--raw-color-pine`). Elsewhere take the
   values from `tokens.json`.
3. Use the logo files in `logos/` as they are. Never redraw, recolour or stretch them.
4. Put text only on a ground that `contrast.md` lists with "pass". A new pair is added to `tokens.json` and
   measured first.
5. `index.html` shows everything in a browser.
