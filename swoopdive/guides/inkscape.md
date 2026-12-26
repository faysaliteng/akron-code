---
id: inkscape
name: Inkscape
mac: Inkscape
win: inkscape.exe
linux: Inkscape; inkscape
sites:
about: free vector drawing, SVG
checked: 1.4, 2026-12-25
sources: https://inkscape.org/doc/keys.html, https://inkscape.org/doc/tutorials/basic/tutorial-basic.html, https://inkscape-manuals.readthedocs.io/en/latest/import-pictures.html, https://inkscape-manuals.readthedocs.io/en/latest/export-png.html, https://inkscape-manuals.readthedocs.io/en/latest/export-pdf.html, https://inkscape-manuals.readthedocs.io/en/latest/writing-text.html, https://inkscape-manuals.readthedocs.io/en/latest/tracing-an-image.html, https://inkscape-manuals.readthedocs.io/en/latest/interface.html, https://inkscape-manuals.readthedocs.io/en/latest/clipping-and-masking.html, https://wiki.inkscape.org/wiki/Release_notes/1.2
---
- Keys here with ctrl; on the Mac it is cmd.
- Picture in: File > Import (ctrl+i), type the path, choose Embed so that the drawing does not depend on the file.
- Size and place: Selector, the arrow at the top of the toolbox (s), click the object. Drag it to move, drag an arrow handle to scale (ctrl keeps proportions), click once more for the turn handles.
- Exact: with the Selector active type X, Y, W, H in the bar above the page; unit beside them, lock between W and H for proportions; `return`.
- Text: Text tool (t), click and type, or drag a frame. Font and size in the bar above, or Text > Text and Font, then Apply.
- Fill: click a colour in the palette at the bottom. Outline: shift+click it. More under Object > Fill and Stroke (ctrl+shift+f).
- PNG: File > Export (ctrl+shift+e), panel at the right, Single Image: choose Page, Selection or Custom, type Width or dpi, folder and name, press Export.
- PDF: File > Save a Copy, choose PDF as type. All pages are in it.
- Page size: File > Document Properties (ctrl+shift+d). Fit to the drawing: ctrl+shift+r.
- Any command by name: ?, type, `return`.
- Careful: Save writes SVG. Keep it and export the other formats beside it.
- Careful: letters choose tools, but the Text tool types them. Click the Selector first.
- Careful: keys go to the open panel; `escape` returns to the page.
- Careful: lost view: 5 shows the page, 4 the drawing, 3 the selection.

## drawing
- Order: page_up and page_down one step, home and end to the front and the back. Panel: Layer > Layers and Objects (ctrl+shift+l).
- Align: Object > Align and Distribute (ctrl+shift+a), mark the objects first, choose what they align to.
- Group ctrl+g, ungroup ctrl+u. Melt shapes into one: Path > Union (ctrl++).
- Cut a picture to a shape: put the shape on top, mark both, Object > Clip > Set.
- Picture to shapes: mark it, Path > Trace Bitmap (shift+alt+b), Single scan for one colour, Multiple scans for more, look at the preview, Apply. The result lies exactly on the picture: drag it aside, then delete the picture.
- Several pages: Page tool, the lowest icon in the toolbox.
- Red frame instead of a picture: the linked file is missing.
- Red border around a text frame: the text does not fit; drag the frame larger.
- Panels gone: f12.
