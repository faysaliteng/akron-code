---
id: freecad
name: FreeCAD
mac: FreeCAD
win: FreeCAD.exe; freecad.exe
linux: FreeCAD; freecad
sites:
about: exact 3D parts from sketches, for making and printing
checked: 26.3, 2026-12-25
sources: https://wiki.freecad.org/Getting_started, https://wiki.freecad.org/Interface, https://wiki.freecad.org/Mouse_navigation, https://wiki.freecad.org/Release_notes_26.3, https://wiki.freecad.org/PartDesign_Workbench, https://wiki.freecad.org/PartDesign_Pad, https://wiki.freecad.org/PartDesign_Pocket, https://wiki.freecad.org/PartDesign_Fillet, https://wiki.freecad.org/Sketcher_Workbench, https://wiki.freecad.org/Sketcher_NewSketch, https://wiki.freecad.org/Sketcher_LeaveSketch, https://wiki.freecad.org/Sketcher_Dimension, https://wiki.freecad.org/Sketcher_CreateRectangle, https://wiki.freecad.org/Part_Workbench, https://wiki.freecad.org/Std_TransformManip, https://wiki.freecad.org/Std_Export, https://wiki.freecad.org/Std_ViewFitAll, https://github.com/FreeCAD/FreeCAD/blob/26.3/src/Gui/CommandView.cpp
---
- The workbench list in the toolbar decides which menus and tools exist. Part Design for a part from sketches, Part for ready-made solids. A tool is missing? Look at that list first.
- Left: the tree with every step on top, its properties below. A running tool shows its settings there as Tasks; finish them with OK.
- Usual way: Part Design > New Body, New Sketch, click a plane, draw a closed outline, close the sketch, Pad, type the length, OK.
- Next step on the part: click a flat face, New Sketch, draw, close, then Pad adds or Pocket cuts.
- Round edges: click the edges (ctrl or cmd adds more), Fillet or Chamfer, type the size, OK.
- Change something later: double-click that step in the tree, change the number, OK.
- View: navigation cube at the upper right, click a face or corner, drag it to turn. Wheel zooms, dragging with the wheel held moves the picture.
- Keys in the view: 0 slanted, 1 front, 2 top, 3 right, v then f shows everything.
- Hide or show the selected thing: `space`.
- The model does not follow a change: Edit > Recompute (cmd+r or ctrl+r).
- Undo: cmd+z or ctrl+z. Save: File > Save.
- Menu names here are English; in another language go by place, icon or shortcut.
- Careful: an open Tasks panel blocks other tools; press OK or Cancel first. A file saved here may not open fully in an older version.

## sketch
- Tools are in the toolbar and in the Sketch menu > Geometries and Constraints.
- Rectangle: choose it, click a corner, move, type the width in the field at the pointer, `tab`, the height, `return`.
- Circle: click the middle, move, type the size, `return`. Line and Polyline: click point to point, last point on the first.
- Exact size later: Dimension tool (d), click a line, or two points, click an empty place, type the value, `return`. A double-click on a number changes it.
- Tie it to the origin: Dimension from a corner to the origin, or put the corner on it.
- The Tasks panel tells how many degrees of freedom are left. Zero means everything is fixed.
- End a tool with a right-click or `escape`. Close the sketch: OK at the top of the Tasks panel, or Sketch > Leave Sketch.
- Careful: Pad works only with closed outlines without gaps or crossing lines. `escape` with no tool running closes the sketch.

## solids
- Workbench Part: buttons for Cube, Cylinder, Sphere, Cone, Torus, Tube. One click adds it at the origin.
- Size: click it in the tree, type Length, Width, Height or Radius in the properties below.
- Move: select it, Edit > Transform, drag the arrows and balls, or type the values in Tasks, OK.
- Exact place: properties > Placement > Position.
- Combine: select two solids in the tree with ctrl (cmd on a Mac), then Union, Cut or Intersection. For Cut the first selected one stays, the second is taken away.
- Edges: Part > Fillet or Chamfer, tick the edges in the list, type the radius, OK.
- Careful: the original solids are still in the tree below the result. Delete one and the result breaks.

## export
- Click the finished Body (or the last result) in the tree, only that one.
- File > Export (cmd+e or ctrl+e), choose the type: STEP for other CAD programs, STL or 3MF for printing. Type the name, Save.
- Careful: cmd+a or ctrl+a also takes hidden steps, which gives several parts on top of each other. Without a selection there is nothing to export.
