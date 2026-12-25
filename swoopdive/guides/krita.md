---
id: krita
name: Krita
mac: Krita
win: krita.exe
linux: Krita; krita
sites:
about: digital painting
checked: 5.3, 2026-12-25
sources: https://docs.krita.org/en/reference_manual/main_menu/file_menu.html, https://docs.krita.org/en/reference_manual/main_menu/image_menu.html, https://docs.krita.org/en/reference_manual/main_menu/layers_menu.html, https://docs.krita.org/en/reference_manual/main_menu/select_menu.html, https://docs.krita.org/en/reference_manual/tools/text.html, https://docs.krita.org/en/reference_manual/tools/crop.html, https://docs.krita.org/en/reference_manual/tools/transform.html, https://docs.krita.org/en/reference_manual/dockers/layers.html, https://docs.krita.org/en/reference_manual/dockers/text_properties.html, https://docs.krita.org/en/reference_manual/layers_and_masks/transparency_masks.html, https://docs.krita.org/en/user_manual/python_scripting/introduction_to_python_scripting.html
---
- Keys here are for Windows; on the Mac the menus show the right ones.
- New picture: File > New (ctrl+n), tab Dimensions: Width, Height, unit, Create.
- Picture into the open one: Layers > Import/Export > Import Layer.
- Exact size: Image > Scale to New Size (ctrl+alt+i). More or less room around it: Image > Resize Canvas (ctrl+alt+c).
- Move, scale, turn a layer: click it in the Layers panel, Transform tool in the toolbox, drag the handles (shift keeps proportions) or type the values in Tool Options. `return` ends it, `escape` drops it.
- Crop: Crop tool, drag a box, or type position, width and height in Tool Options (the locks hold a value), then press Crop there.
- Text: Text tool, click for a line or drag for wrapped text, replace the sample text. Font and size: Text Properties panel, tab Character; the button for it is in Tool Options. Click outside the text to end.
- Layers: the + at the lower left of the Layers panel adds one; the arrow beside it lists the kinds.
- PNG or JPEG: File > Export, type name and ending, then the options window, OK. File > Save keeps the .kra file with its layers.
- Any command by name: ctrl+return, type, choose.
- Careful: most shortcuts do not work while text is edited.
- Careful: a tool paints on the marked layer only, and only inside a selection. Nothing appears: Select > Deselect (ctrl+shift+a), then look which layer is marked.
- Careful: PNG and JPEG hold no layers. Save the .kra first, then use Export for the picture.
- Careful: before 5.3 text opened in a separate editor window; press Save there.

## selection
- Even area: Contiguous Selection tool, click it. Shift+click adds, alt+click takes away. Invert: ctrl+shift+i. Last selection again: ctrl+shift+d.
- Hide the background without losing it: select the subject, then in the Layers panel arrow beside + > Transparency Mask. Paint on the mask: black hides, white shows.
- Cut the picture to a selection: Image > Trim to Selection.
- Export with transparency needs PNG.
- Numbered copies of the work: File > Save Incremental Version (ctrl+alt+s).
- Only when the user asks for a script: Tools > Scripts > Scripter.
