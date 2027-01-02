# Components and pages

## A component page

Take `examples/tillowmere/components/button.html` as the pattern: link back to the index, one sentence on what it is
for, all states with their names, keyboard. The pseudo-states cannot be seen on a still page, so the CSS gives each a
class as well, used only there:

```css
.button:hover, .button.is-hover { background: var(--color-action-hover); }
```

## States and keys

Use the real HTML element; it brings most of the keyboard behaviour with it.

| Component | Element | States to show | Keys |
|---|---|---|---|
| Button | `<button>`, or `<a href>` when it leads somewhere | rest, pointer, focus, pressed, working, not available | Tab; Enter and Space (a link: Enter) |
| Text field | `<label>` and `<input>` or `<textarea>` | rest, filled, focus, error, not available | Tab; a click on the label |
| Choice | `<input type="checkbox">`, `<input type="radio">` in a `<fieldset>` | off, on, focus, error, not available | Space; arrow keys among radios |
| Selection | `<select>` | rest, focus, error, not available | arrow keys, first letters |
| Notice | `<p>` or `<div>`; `role="alert"` only for what is urgent and appears later | information, success, error | none |
| Card | `<article>`; one link inside, not a link around everything | rest, pointer, focus, no picture | Tab to the link |
| Navigation | `<nav>` with a list of links | rest, pointer, focus, present page (`aria-current="page"`) | Tab, Enter |
| Table | `<table>` with `<th scope>` | rest, empty, narrow window | Tab, when it scrolls (`tabindex="0"` and a name on the scrolling box) |
| Dialog | `<dialog>` opened with `showModal()` | open, working, error | Escape closes, focus goes back to the button that opened it |

## Rules for all of them

- Focus: a ring of at least 2 px with 3:1 against the ground, by `:focus-visible`. Never `outline: none` without
  something better in its place. Nothing that sticks to the edge of the window may cover the focused element.
- Targets at least 24 by 24 px (WCAG 2.2, 2.5.8), better 44.
- An error is told in words, next to its field, tied to it with `aria-describedby`, with `aria-invalid="true"` on the
  field. Colour and a red edge alone are not enough.
- "Not available" uses `disabled`. If people need to know why, leave the control usable and explain.
- Movement only for a reason, short, and switched off under `prefers-reduced-motion: reduce`.
- Everything still works at 200 % zoom and in a window 320 px wide.
- Words in the brand's voice and from its world. No filler text.

## Every page of the folder

- `<!doctype html>`, `<html lang="...">`, `<meta charset="utf-8">`, a viewport line, a title
- relative paths with `/`, capitals exactly as in the file name
- what a browser blocks on a page opened from a folder is not used: `fetch`, module scripts, `<use>` of another file
- `alt` on each `<img>`; `alt=""` for decoration
- order of style sheets: `fonts.css` (if there is one), `tokens.css`, `base.css`, components, then a small `<style>` for
  the page itself
