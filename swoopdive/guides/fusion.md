---
id: fusion
name: Autodesk Fusion
mac: Autodesk Fusion; Autodesk Fusion 360; Fusion
win: Fusion360.exe; Fusion 360.exe
sites:
about: 3D parts and assemblies, for making and printing
checked: online help of 2026-12-25, 2026-12-25
sources: https://help.autodesk.com/cloudhelp/ENU/Fusion-GetStarted/files/GUID-F0491540-0324-470A-B651-2238D0EFAC30.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-GetStarted/files/GS-THE-FUSION-INTERFACE.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-GetStarted/files/GS-NAVIGATION-BAR.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-GetStarted/files/GS-VIEWCUBE.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-GetStarted/files/GUID-6514ABC1-CB75-4F0B-AB0E-316FAD36BA93.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-Sketch/files/SKT-CREATE-RECTANGLES.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-Sketch/files/SKT-CREATE-DIMENSIONS.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-Sketch/files/SKT-FULLY-DEFINE-CONSTRAIN-SKETCH.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-Model/files/SLD-MEASURE.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-Model/files/GUID-D59206EC-875D-4890-8088-AD23E5364951.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-Model/files/SLD-EXTRUDE-SOLID.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-Model/files/GUID-02F9ADA3-7556-42A9-8AD1-552728D537AB.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-Model/files/SLD-FILLET-SOLID.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-Designs/files/ASM-USE-TIMELINE.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-Designs/files/ASM-SAVE-DESIGN.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-Designs/files/ASM-EXPORT-DESIGN.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-Designs/files/ASM-CREATE-DESIGN.htm, https://help.autodesk.com/cloudhelp/ENU/Fusion-Mesh/files/MESH-SAVE-AS-MESH.htm
---
- The menu at the left end of the toolbar switches the workspace (Design, Render, Drawing ...). In Design the tabs Solid, Surface, Mesh change the tools.
- Browser at the left: bodies, sketches, planes; the eye beside a name hides it. Timeline at the bottom: every step.
- New: File > New, choose Part or Assembly, Create New.
- Usual way: Solid tab > Create Sketch, click a plane or a flat face, draw, Finish Sketch in the toolbar, then Extrude.
- Extrude (e): click the closed area, drag the arrow or type the Distance, choose the Operation (New Body, Join, Cut), OK.
- Change a face or edge directly: Press Pull (q), click it, drag the arrow or type, OK.
- Round edges: Modify > Fillet (f), click the edges, drag or type the radius, OK. Hole: h. Move: m.
- View: click a face or corner of the cube at the upper right, drag it to turn; the house beside it goes back. Wheel zooms, dragging with the wheel held moves the picture, with shift it turns. Fit is in the bar at the bottom.
- Find any tool: press s, type its name, click it.
- Right-click in the drawing: ring of common commands, Repeat on top.
- Change a step: double-click it in the timeline, type, OK.
- Save: cmd+s or ctrl+s. It goes to the user's cloud project; the first time it asks for name and place.
- Menu names here are English; in another language go by place, icon or shortcut.
- Careful: single letters start tools only while no text field is active. OK or Cancel an open tool window before the next tool.

## sketch
- Tools: Sketch tab in the toolbar > Create: Line (l), Rectangle (r), Circle (c). Trim (t) and Offset (o) are under Modify.
- Rectangle: click a corner, move, type length and width into the fields that appear, click to place, `return` ends the tool.
- Size later: Create > Sketch Dimension (d), click a line, two points or a circle, move away, type, `return`, click to place. Double-click a number to change it.
- Black lines are fixed by sizes and rules, blue ones can still move.
- Take edges of the part into the sketch: Project (p), click them, OK.
- Helper line instead of a real one: select it, x.
- Extrude fills only closed outlines. In its window Thin Extrude also takes open lines, for walls.
- A red lock on the sketch in the Browser means every line is fixed.
- Finish Sketch in the toolbar. Later: double-click the sketch in the Browser or timeline.

## changes
- Timeline: double-click edits, right-click > Suppress Features switches a step off, dragging changes the order. A step cannot stand before one it depends on.
- Suppressing a step also switches off everything that was built on it.
- Named sizes: Modify > Change Parameters, type the new value beside the name; everything follows.
- Colour and material look: Appearance (a), drag a sample onto the body or a face.
- Measure: Inspect > Measure (i), click one or two things.
- Careful: deleting an early step can break the later ones. Look at the timeline afterwards, cmd+z or ctrl+z takes it back.

## export
- For 3D printing: right-click the body in the Browser > Save As Mesh, Format STL or 3MF, check the unit, OK, choose the folder, Save.
- Other programs: File > Export, name, Type (STEP, F3D, DXF, OBJ ...), choose the location on this computer, Export.
- Careful: the exported file is a copy without a link to the design. After a change export again.
