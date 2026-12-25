---
id: illustrator
name: Adobe Illustrator
mac: Adobe Illustrator 2027; Adobe Illustrator 2026; Adobe Illustrator 2025; Adobe Illustrator; Illustrator
win: Illustrator.exe
sites:
about: vector drawing, logos, illustration
checked: 31.0, 2026-12-25
sources: https://helpx.adobe.com/illustrator/using/default-keyboard-shortcuts.html, https://helpx.adobe.com/illustrator/desktop/add-and-import-files/import-other-file-types/place-multiple-files-in-a-document.html, https://helpx.adobe.com/illustrator/desktop/manage-objects/reshape-transform-objects/transform-panel-overview.html, https://helpx.adobe.com/illustrator/desktop/create-manage-artboards/add-edit-artboards/resize-artboards.html, https://helpx.adobe.com/illustrator/desktop/design-with-text/add-manage-text/add-text-illustrator-text-tools.html, https://helpx.adobe.com/illustrator/desktop/manage-objects/edit-objects/crop-images-in-illustrator.html, https://helpx.adobe.com/illustrator/desktop/save-and-export/export-files-to-different-formats/export-artwork-from-illustrator.html, https://helpx.adobe.com/illustrator/desktop/save-and-export/export-files-to-different-formats/export-for-screens.html, https://helpx.adobe.com/illustrator/desktop/save-and-export/export-files-to-different-formats/save-and-export-adobe-pdf-files.html, https://helpx.adobe.com/illustrator/desktop/automate-visualize-data/automate-actions/install-and-run-scripts.html
---
- Picture in: File > Place (shift+cmd/ctrl+p), type the path. The pointer now carries the picture: click sets it at its own size, a drag sets the size. Link off in the dialog puts the picture into the document.
- Size and place: Selection tool (v), click the object, drag a corner handle (shift keeps proportions). Exact: Window > Transform, type X, Y, W, H; close the chain for proportions, pick the reference point in the small grid.
- No handles to see: shift+cmd/ctrl+b shows the box.
- Page size: Artboard tool (shift+o), click the artboard, type W and H in the Properties or Control panel. `escape` leaves.
- Text: Type tool (t), click and type, then click the Selection tool. Font and size: Window > Type > Character.
- Crop a picture: click it, Object > Crop Image, drag the handles or type Width and Height in the Control panel, Apply. The rest is gone.
- Picture to shapes: click it, Window > Image Trace, choose a preset.
- PNG or JPEG: File > Export > Export As: name, folder, format, tick Use Artboards (one file for each page), Export, then the options window.
- PDF or SVG: File > Save a Copy, so the .ai file stays open.
- Careful: Missing Fonts window at opening: Close opens it without a change; Replace Fonts changes the look.
- Careful: single letters choose tools; inside text they are typed.
- Careful: the floating task bar can cover the art; hide it with Window > Contextual Task Bar.
- Careful: the save window may offer the cloud first; choose the computer.

## export
- Several sizes or artboards: File > Export > Export for Screens (opt+cmd+e, alt+ctrl+e). Tab Artboards or Assets, tick what is needed, format and scale at the right, folder in Export to, then Export Artboard.
- Export As adds the artboard name or number to each file name; expect that when checking the result.
- PNG and JPEG are written in the background; wait until the progress sign in the menu bar is gone.
- SVG holds only the active artboard: click the right one first.
- Save As PDF leaves the PDF open instead of the .ai file; Save a Copy avoids that.

## drawing
- Tools in the left bar: Pen (p), Rectangle (m), Ellipse (l), Selection (v), Direct Selection (a) for single points. Drag to draw, shift for equal sides.
- Exact turn, scale or mirror: choose the Rotate, Scale or Reflect tool, opt/alt+click the turning point, type the values.
- Group cmd/ctrl+g, lock cmd/ctrl+2, hide cmd/ctrl+3. Front shift+cmd/ctrl+], back shift+cmd/ctrl+[.
- Repeat the last move or turn: cmd/ctrl+d. Join two ends: cmd/ctrl+j.
- Paste at the same place: shift+cmd/ctrl+v. In front cmd/ctrl+f, behind cmd/ctrl+b.
- Everything suddenly in thin lines: outline view is on, cmd/ctrl+y ends it.
- Undo a trace: Object > Image Trace > Release.
- Missing picture: Window > Links, choose it, Relink.
- Only when the user asks for a script: File > Scripts > Other Script.
