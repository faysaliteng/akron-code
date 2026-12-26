---
id: autocad
name: AutoCAD
mac: AutoCAD 2027; AutoCAD 2026; AutoCAD 2025; AutoCAD
win: acad.exe
sites:
about: exact 2D drawings and plans, also 3D
checked: 2027, 2026-12-25
sources: https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-D20EF1D7-4135-48A7-B68E-65BF3BFF3D70.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-C5C9380F-5469-4858-B306-B1BFFC19C0A9.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-ACAA0279-047D-458E-889F-60BBFDD40489.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-3EBD4C17-F0A5-49FA-B131-4AABE2E727DB.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-57CDDB6C-B12B-46CE-B9C5-22EFC17258FF.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-377C261F-EEF1-4438-A80D-6760CAE37B81.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-531FB60D-833B-4813-927A-42275CF6777D.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-03C613B3-D18D-4FFE-B9D1-71C20A559D19.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-3C7BDDBD-46F5-440B-98E2-884996D3B6E8.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-01DE459C-21A7-4E92-A1D6-E2C36CD89F0C.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-6B3E3B5D-3AE2-4162-A5FE-CFE42AB0743B.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-B297EBD9-D68C-47E1-87CE-1B3798496599.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-CF9C88AB-CD49-44A4-8A85-C26F60B828DA.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-45C1A271-9650-4927-858F-B3BDB19B3E6C.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-FC9DE424-67E0-46E8-BCD7-C08B716F392D.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-09F5021E-1348-424E-866D-A0B07681286B.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-MAC-Core/files/GUID-45C1A271-9650-4927-858F-B3BDB19B3E6C.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-264D3513-0D22-4461-82D6-14F391BC5CDE.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-Core/files/GUID-EC9C6D47-814E-476D-840F-04104CF72B78.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-MAC-Core/files/GUID-625D0F08-A320-48A1-9E36-01F06CF51502.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-MAC-Core/files/GUID-D2820944-F8F0-4810-9E85-C41604FF58D9.htm, https://help.autodesk.com/cloudhelp/2027/ENU/AutoCAD-MAC-Core/files/GUID-310657DF-8614-4125-B2E7-1FBF8B67333F.htm
---
- Read the command line at the bottom after every click: it says what is expected next. Choices stand in [ ]: click one, or type its capital letter and `return`.
- [win] Tools: Home tab, panels Draw, Modify, Annotation, Layers. The arrow in a panel's title shows more tools.
- [mac] Tools: Tool Sets panel at the left (cmd+1); hold a tool with a small arrow for more. Properties cmd+5, Layers cmd+4, command line cmd+3.
- [mac] The search field in the Help menu finds any command.
- Line: click the tool, click the start, point in the direction, type the length, `return`; again for the next piece. `return` ends, c and `return` closes the shape.
- Rectangle: click a corner, type `@400,300`, `return`. Circle: click the middle, type the radius, `return`.
- `space` or `return` with no tool running repeats the last one. `escape` gets out of everything.
- Select: click things one by one, or a box: from left to right takes only what is fully inside, from right to left also what it touches.
- Move, Copy, Rotate: tool, click the objects, `return`, click a base point, then the new place or type a distance.
- Meet end points exactly: object snap on; straight lines only: ortho. Both are buttons in the status bar at the bottom (f3 and f8 on Windows).
- Wheel zooms, dragging with the wheel held moves the picture.
- Undo: cmd+z or ctrl+z.
- Menu names here are English; in another language go by place, icon or shortcut.
- Careful: typing goes to the command line at once, so letters start commands. Clear a half-typed one with `escape`.

## editing
- Select without a tool: small squares (grips) appear. Click one, move, click: an end point stretches, the middle of a line or the centre of a circle moves the object.
- Trim: tool, click the pieces to cut away near the end that should go, or drag across them, `return`.
- Offset: type the distance, `return`, click the line, click the side; good for wall thickness.
- Erase: select, `delete`.
- Typed points: `@400,0` counts from the last point, `@6.5<45` is length and angle.
- Short names in the command line: l line, c circle, m move, e erase, la layers, z zoom.
- Exact values of one object: select it, Properties panel (ctrl+1 on Windows, cmd+5 on a Mac), type in the field, `return`.
- Lost the drawing? z, `return`, e, `return` shows everything.

## layers
- [win] Home tab > Layers panel > Layer Properties. New Layer, type the name, click its colour, line type or width to change them. Set Current: new objects go there.
- [mac] Layers palette (cmd+4) has the same list.
- Put objects on another layer: select them, choose the layer in the Layer field of the Properties panel, `escape`.
- The icon in the On column hides a layer, the lock protects it. Objects on a locked layer show no grips.
- Careful: something cannot be seen or changed? Its layer is off, frozen or locked. The current layer, layer 0 and layers in use cannot be deleted.

## notes
- [win] Dimension: Home tab > Annotation panel > Dimension.
- [mac] Dimension: Tool Sets > Drafting tab > Dimension, or the Dimension menu.
- Then point at a line, circle or corner: a preview shows the fitting size. Click it (or two points), move away, click to place. The next one can follow at once.
- Text: Multiline Text, click two corners of the box, type, click outside.
- Hatch or fill: Hatch in the Draw panel, choose the pattern in the tab that opens, click inside each closed area, `return`.
- Careful: a hatch needs a closed border. If it spreads or fails, look for a gap at the corners.

## export
- PDF: Plot (ctrl+p on Windows; on a Mac type PLOT, `return`). Printer: a name with PDF, such as AutoCAD PDF (General Documentation). Choose the paper size, What to plot (or print): Extents for everything or Window for a part, look at the preview, OK or Plot, choose the folder.
- Layout tabs at the lower left hold the finished sheets, Model holds the drawing itself. Click the wanted tab first.
- Several sheets in one PDF: the PUBLISH command.
- Other version or format: File > Save As, choose the type.
- Careful: a real printer in that list prints on paper. Check the name before OK.
