---
id: photoshop
name: Adobe Photoshop
mac: Adobe Photoshop 2027; Adobe Photoshop 2026; Adobe Photoshop 2025; Adobe Photoshop
win: Photoshop.exe
sites:
about: photo editing, compositing, retouching
checked: 28.1, 2026-12-25
sources: https://helpx.adobe.com/photoshop/desktop/create-open-import-images/import-files/place-a-file-in-photoshop.html, https://helpx.adobe.com/photoshop/using/free-transformations-images-shapes-paths.html, https://helpx.adobe.com/photoshop/desktop/crop-resize-transform/resize-adjust-resolution/resize-images.html, https://helpx.adobe.com/photoshop/desktop/crop-resize-transform/crop-straighten/crop-photos.html, https://helpx.adobe.com/photoshop/desktop/text-typography/get-started-with-text/add-text.html, https://helpx.adobe.com/photoshop/desktop/repair-retouch/remove-objects-fill-space/remove-background-in-your-images.html, https://helpx.adobe.com/photoshop/desktop/save-and-export/export-files-to-different-formats/fine-tune-your-export-settings-using-the-export-as-option.html, https://helpx.adobe.com/photoshop/desktop/save-and-export/export-files-to-different-formats/export-layers-as-files.html, https://helpx.adobe.com/photoshop/desktop/get-started/learn-the-basics/access-discover-panel.html, https://helpx.adobe.com/photoshop/desktop/automate-tasks/automation-settings-and-presets/automate-photoshop-with-scripts.html
---
- Open: File > Open (cmd/ctrl+o), type the path in the file dialog.
- Picture into the open document: File > Place Embedded. It comes in a box as its own layer. Drag a corner, drag inside to move, or type X, Y, W, H in the options bar at the top (link icon keeps proportions). End with the tick there or `return`.
- Resize or turn a layer: click it in Layers, Edit > Free Transform (cmd/ctrl+t), same handles and fields.
- Exact image size: Image > Image Size (cmd+opt+i, ctrl+alt+i): unit, Width, Height, OK. Only the area around it: Image > Canvas Size.
- Crop: Crop tool (c) in the left toolbar, drag the edges or choose a ratio or W x H in the options bar, `return`.
- Text: Type tool (t), click for a line or drag a frame, type over the sample text. Font and size: options bar or Window > Character. End with the tick.
- Remove background: click the layer in Layers, magnifier at the top right (cmd/ctrl+f), Browse > Quick Actions > Remove Background.
- Export: File > Export > Export As: format, size, Export, then folder and name. Save As keeps layers; other formats are under File > Save a Copy.
- Careful: finish an open box or text (tick, or `escape` to drop it) before the next step.
- Careful: single letters choose tools, but inside a text layer they are typed.
- Careful: a layer called Background cannot be transformed until you click its lock in Layers.
- Careful: the save window may offer the cloud first; choose the computer there.
- Careful: a missing font message appears when old text is edited; Replace changes the look, so ask first.

## selection
- Main subject: Object Selection tool (w) in the left toolbar, then the Select Subject button in the options bar. One object: same tool, point at it or drag a box around it.
- Fine edges and hair: Select and Mask button in the options bar (opt+cmd+r, alt+ctrl+r).
- After Remove Background the rest is only hidden by a mask: click the mask picture beside the layer, Brush (b), paint black to hide, white to show. d and x set and swap black and white.
- Invert: shift+cmd/ctrl+i. Deselect: cmd/ctrl+d. Fill window: shift+f5. Soft edge: shift+f6.
- Copy what is visible from all layers: shift+cmd/ctrl+c. Paste at the same place: shift+cmd/ctrl+v.
- Discover panel wants the internet; without it use Select Subject and a mask.

## export
- Export As shows format, quality and scale at the side; the file name and folder come in the file dialog after Export.
- Always the same format and folder: set them once in Preferences > Export, then File > Export > Quick Export.
- Every layer as a file: File > Export > Layers to Files: folder, name start, file type, Run.
- JPEG through File > Save a Copy: choose the format, correct the name (the word copy may be added), Save, then quality 0 to 12, OK.
- Transparent parts stay only in PNG and similar formats, not in JPEG.
- Many files at once: File > Scripts > Image Processor.
- Crop with Delete Cropped Pixels off in the options bar keeps the outer part for later.
- Only when the user asks for a script: File > Scripts > Browse runs a script file.
