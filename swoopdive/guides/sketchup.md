---
id: sketchup
name: SketchUp
mac: SketchUp; SketchUp 2027
win: SketchUp.exe
sites: app.sketchup.com
about: 3D drawing for buildings, rooms and furniture
checked: 2027.0, 2026-12-25
sources: https://help.sketchup.com/en/default-keyboard-shortcuts, https://help.sketchup.com/en/using-measurements-box, https://help.sketchup.com/en/sketchup/search-tools-commands-and-extensions, https://help.sketchup.com/en/sketchup/drawing-basic-shapes, https://help.sketchup.com/en/sketchup/pushing-and-pulling-shapes-3d, https://help.sketchup.com/en/sketchup/moving-entities-around, https://help.sketchup.com/en/sketchup/scaling-your-model-or-parts-your-model, https://help.sketchup.com/en/sketchup/flipping-mirroring-rotating-and-arrays, https://help.sketchup.com/en/sketchup/grouping-geometry, https://help.sketchup.com/en/sketchup/creating-basic-component, https://help.sketchup.com/en/sketchup/applying-materials, https://help.sketchup.com/en/sketchup/viewing-model, https://help.sketchup.com/en/sketchup-web-shortcuts, https://help.sketchup.com/en/sketchup/importing-and-exporting-image-files, https://help.sketchup.com/en/sketchup/importing-and-exporting-stl-files-3d-printing, https://help.sketchup.com/en/sketchup/using-sketchup-data-other-modeling-programs-or-tools, https://download.sketchup.com/QRC2026/HC-QRC2026-en-SU-mac.pdf, https://download.sketchup.com/QRC2026/HC-QRC2026-en-SU-windows.pdf
---
- Tools are in the toolbar and in the Draw and Tools menus; one letter starts each. Choose the tool, then click in the drawing: click, move, click.
- Exact sizes: right after or during a tool just type the number and `return`, without clicking anywhere. It shows in the Measurements box at the lower right. Units may follow: 3m, 25cm, 10mm.
- Block: Rectangle (r), click a corner, move, click, type `4m,3m`, `return`. Then Push/Pull (p), click the face, move, type the height, `return`.
- Hole or window: draw a rectangle on the wall, Push/Pull it back to the other side of the wall.
- Move (m), Rotate (q), Scale (s): select first with the arrow tool (`space`). An arrow key locks the direction to an axis.
- Copy: Move tool, tap ctrl (option on a Mac), click, move, click; then typing `5x` and `return` makes five in a row.
- Look: orbit with the wheel held down, shift + wheel held pans, wheel zooms, Zoom Extents (shift+z) shows all. Camera menu: Top, Front, Iso.
- Find a tool: search button at the left of the toolbar (shift+s), type, click the result.
- Undo: cmd+z or ctrl+z. `escape` starts the tool over.
- Menu names here are English; in another language go by place, icon or shortcut.
- Careful: loose faces and edges stick to whatever they touch. As soon as a part is done: triple-click it, right-click > Make Group. Double-click a group to work inside, click outside to leave.

## shapes
- Circle (c): click the middle, move, type the radius, `return`. Line (l): click point to point; a closed outline becomes a face.
- Offset (f): click a face, move inwards, type the distance: gives a frame or wall thickness.
- Repeat the same height: double-click the next face with Push/Pull. New block on top instead of a taller one: tap ctrl (option on a Mac) first.
- Rotate: click the middle, click a start direction, move, type the angle, `return`.
- Scale: drag a green grip; corner grips keep the proportions. A typed number is the factor, `2m` a real size.
- Mirror: select, Flip tool (Edit menu), click one of the three coloured planes. ctrl (option on a Mac) keeps the original too.
- Rows: after a copy with Move, `5x` repeats it, `5/` fills the gap evenly.
- Shape along a path (gutter, frame): select the path, Follow Me tool, click the profile face.
- Many equal things (windows, chairs): select, Edit > Make Component (g). A change inside one changes all.
- Whole model in the wrong size: Tape Measure (t), click both ends of a known edge, type the true length, `return`, Yes.

## materials
- Paint Bucket (b), choose a collection and a material in the Materials panel, click the faces.
- Take a material from the model: hold alt (cmd on a Mac) and click a face, let go, then click others.
- Remove: choose Default in the panel, click the face.
- A picture as material: File > Import, choose the file, Use As Texture, Import, click a corner on the face, then a second point for the size.
- Swap one material everywhere: choose the new one, shift+click a face that has the old one.
- Nothing visible? The style may hide materials: Shaded with Textures button in the Style toolbar.
- Careful: a click on a closed group paints the group as a whole. For one face, double-click the group first.

## export
- Picture of the view: File > Export > 2D Graphic, type PNG or JPEG, Options for size and transparent background, Export.
- 3D file: File > Export > 3D Model, choose the type (STL for printing, OBJ, DAE, FBX, DWG), name it, Export. Which types are offered depends on the user's plan.
- Set the view first: Camera menu (Parallel Projection with Top or Front gives a plan).
- For 3D printing the part must be one closed solid.
