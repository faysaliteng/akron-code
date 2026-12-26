---
id: gimp
name: GIMP
mac: GIMP
win: gimp-3.exe; gimp-3.2.exe; gimp-3.0.exe; gimp.exe
linux: GIMP; GNU Image Manipulation Program; gimp
sites:
about: free photo editor
checked: 3.2, 2026-12-25
sources: https://docs.gimp.org/3.2/en/gimp-export-dialog.html, https://docs.gimp.org/3.2/en/gimp-file-open-as-layer.html, https://docs.gimp.org/3.2/en/gimp-image-scale.html, https://docs.gimp.org/3.2/en/gimp-tool-crop.html, https://docs.gimp.org/3.2/en/gimp-tool-text.html, https://docs.gimp.org/3.2/en/gimp-tool-scale.html, https://docs.gimp.org/3.2/en/gimp-tool-move.html, https://docs.gimp.org/3.2/en/gimp-tool-fuzzy-select.html, https://docs.gimp.org/3.2/en/gimp-tool-foreground-select.html, https://docs.gimp.org/3.2/en/gimp-layer-alpha-add.html, https://docs.gimp.org/3.2/en/gimp-help-search-and-run.html, https://docs.gimp.org/3.2/en/gimp-using-getting-unstuck-gui.html
---
- Save writes only GIMP's own .xcf file. PNG or JPEG: File > Export As, type folder and name with the ending (.png, .jpg), Export, then Export again in the second window with the quality.
- Picture on top of the open one: File > Open as Layers.
- Exact size of the whole picture: Image > Scale Image, Width and Height (chain keeps proportions), Scale. More room around it: Image > Canvas Size.
- Size of one layer: Scale tool (shift+s), click the picture, drag the handles or type Width and Height in the small window, Scale.
- Move a layer: Move tool (m), drag. It takes the layer under the pointer; choose Move the active layer in Tool Options to keep to the marked one.
- Crop: Crop tool in the toolbox (shift+c), drag a box, pull its edges, click inside or `return`. Exact Position and Size are fields in Tool Options.
- Text: Text tool (t), click for a line or drag a frame, type. Mark the text, then font and size in the small bar above the box or in Tool Options.
- Any command by name: Help > Search and Run a Command (/), type, double-click the hit.
- Careful: a tool works only on the layer marked in Layers and inside the selection. Nothing happens: check both, or Select > None.
- Careful: panels gone: `tab` brings them back. Tool Options missing: Windows > Dockable Windows > Tool Options.
- Careful: letters are typed while a text box is open; `escape` ends it.
- Careful: File > Overwrite replaces the opened picture without a new name.
- Careful: after a paste, Layers may show a Floating Selection that blocks most commands. Right-click it, To New Layer.

## background
- Even background: Layer > Transparency > Add Alpha Channel, Fuzzy Select tool (u), click the background; drag while clicking to take more or less. Then `delete`. Shift+click adds another area.
- Busy background: Tools > Selection Tools > Foreground Select. Draw roughly around the subject, `return`, paint over the subject with the mouse, Preview mask to check, Select. Then Select > Invert, `delete`.
- Checked squares show what is transparent. Export as PNG; JPEG has no transparency.
- White instead of squares after `delete`: the alpha channel is missing. Undo, add it, delete again.

## script
- Only when the user asks for a script: Filters > Development, the Python-Fu or Script-Fu console.
