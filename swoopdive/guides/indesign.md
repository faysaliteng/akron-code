---
id: indesign
name: Adobe InDesign
mac: Adobe InDesign 2027; Adobe InDesign 2026; Adobe InDesign 2025; Adobe InDesign
win: InDesign.exe
sites:
about: page layout for print and PDF
checked: 22.0.1, 2026-12-25
sources: https://helpx.adobe.com/indesign/using/default-keyboard-shortcuts.html, https://helpx.adobe.com/indesign/desktop/add-graphics-and-media/add-edit-graphics/add-images.html, https://helpx.adobe.com/indesign/desktop/add-graphics-and-media/manage-frames-and-objects/fit-object-to-frame.html, https://helpx.adobe.com/indesign/desktop/add-graphics-and-media/transform-and-arrange-objects/transform-objects.html, https://helpx.adobe.com/indesign/desktop/add-and-manage-text/add-and-manage-text-frames/create-position-text-frames.html, https://helpx.adobe.com/indesign/desktop/save-export-and-publish/save-and-export/export-pdfs-for-printing.html, https://helpx.adobe.com/indesign/desktop/save-export-and-publish/save-and-export/export-to-jpeg-png.html, https://helpx.adobe.com/indesign/desktop/add-graphics-and-media/manage-links/update-restore-replace-links.html, https://helpx.adobe.com/indesign/desktop/fonts/find-and-replace-fonts.html, https://helpx.adobe.com/indesign/desktop/automation-and-scripting/document-automation/automate-workflows-with-scripts.html
---
- Picture or text file in: File > Place (cmd/ctrl+d), type the path. The pointer now carries it: drag a frame, or click into an empty frame. `escape` drops it.
- Fit: click the frame, Object > Fitting > Fill Frame Proportionally (no gaps) or Fit Content Proportionally (nothing cut off).
- Text: Type tool (t) in the left toolbar, drag a frame first, then type. A click on an empty page makes no frame.
- Font and size: mark the text, type into the fields of the Control panel at the top or Type > Character (cmd/ctrl+t), `return`.
- Exact place and size: Selection tool (v), click the frame, type X, Y, W, H in the Control panel or Window > Object & Layout > Transform.
- Move with the Selection tool by dragging inside the frame. Dragging a handle changes only the frame; cmd/ctrl+drag scales the content too.
- PDF: File > Export (cmd/ctrl+e): folder and name, format Adobe PDF (Print), Save; in the second window choose preset and pages, then Export (Save on the Mac). JPEG and PNG go the same way.
- Page as it will print: w switches Preview on and off (not while the text cursor is in a frame).
- Any command by name: Edit > Quick Apply (cmd+return, ctrl+enter), type a part of it, `return`.
- Careful: letters are typed while the text cursor is in a frame. `escape` leaves the text and marks the frame.
- Careful: a red plus at a frame means hidden text; make the frame bigger or the text smaller.
- Careful: File > Place replaces the marked item when Replace Selected Item is ticked. Click an empty place first.
- Careful: windows about missing links or fonts at opening: see topic problems.

## problems
- Missing or changed picture: Window > Links, click the line with the sign, then Relink (type the path) or Update Link. Do this before the export.
- Missing font: Type > Find/Replace Font, choose the missing one, choose another, Change All. It changes the look, so ask first.
- Text does not fit: double-click a handle at the frame edge with the Selection tool and the frame grows with the text.
- Panels gone: `tab` shows them again (only without a text cursor).
- Hand the work over: File > Package collects document, pictures and fonts in one folder.
- The save window may offer the cloud first; choose the computer.

## layout
- New document: File > New > Document, sizes and pages in the pane at the right, Create.
- Several files in one Place: pick them all; left and right change which one the pointer carries, each click or drag sets one.
- Values in a field: `return` applies and leaves, shift+`return` applies and stays.
- Control panel shows Character or Paragraph values: small buttons at its left end (cmd+opt+7, ctrl+alt+7).
- Find and change words: Edit > Find/Change (cmd/ctrl+f).
- Only some pages out: Pages panel, mark them, right-click, Export Pages.
- Only when the user asks for a script: Window > Utilities > Scripts, double-click it.
