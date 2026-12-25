---
id: cinema4d
name: Cinema 4D
mac: Cinema 4D
win: Cinema 4D.exe
sites:
about: 3D modelling, animation and rendering
checked: 2027, 2026-12-25
sources: https://help.maxon.net/c4d/en-us/Content/html/CINEMA_4D_QUICKSTART.html, https://help.maxon.net/c4d/en-us/Content/html/Shortcuts.html, https://help.maxon.net/c4d/en-us/Content/html/5743.html, https://help.maxon.net/c4d/en-us/Content/html/5821.html, https://help.maxon.net/c4d/en-us/Content/html/OBOOLEANGENERATOR.html, https://help.maxon.net/c4d/en-us/Content/html/TOOLEXTRUDEINNER.html, https://help.maxon.net/c4d/en-us/Content/html/5808.html, https://help.maxon.net/c4d/en-us/Content/html/TOOLMOVE.html, https://help.maxon.net/c4d/en-us/Content/html/TOOLEXTRUDE.html, https://help.maxon.net/c4d/en-us/Content/html/5664.html, https://help.maxon.net/c4d/en-us/Content/html/OSDS.html, https://help.maxon.net/c4d/en-us/Content/html/10594.html, https://help.maxon.net/c4d/en-us/Content/html/10638.html, https://help.maxon.net/c4d/en-us/Content/html/10640.html, https://help.maxon.net/c4d/en-us/Content/html/DRENDERSETTINGS-RDATA_GROUP_OUTPUT.html, https://help.maxon.net/c4d/en-us/Content/html/DRENDERSETTINGS-RDATA_GROUP_SAVE.html, https://help.maxon.net/c4d/en-us/Content/html/5878.html, https://help.maxon.net/c4d/en-us/Content/html/5220.html
---
- Object Manager (upper right) lists the scene, Attribute Manager below it holds the settings of what is selected.
- Add a shape: hold the mouse on the blue cube icon, slide to the shape, let go. Icons with a small corner mark all work like that. Same things: Create menu.
- Size: Attribute Manager > Object tab, or drag the small handles on the shape in the view.
- Move, rotate, scale: click the object, e, r or t, drag an arrow, ring or handle. Exact: Attribute Manager > Coordinates tab, P is place, S size, R turn.
- Number fields: click and type, drag sideways, or click the small triangles. Sums such as +1 m work.
- Look: icons above the view, hold and drag them. Or alt+drag turns (option on a Mac), wheel zooms. s shows the selected object, h everything.
- Four views at once and back: view icon at the upper right of the view, or a click with the wheel.
- Group: drag one name onto another in the Object Manager. Many tools work only on what lies under them, or only when they lie under the object.
- Any command: shift+c, type its name, `return`.
- Layout looks strange? Choose Standard at the top right.
- Undo: cmd+z or ctrl+z. Save: cmd+s or ctrl+s.
- Menu names here are English; in another language go by place, icon or shortcut.
- Careful: letters are shortcuts while the pointer is over a view or list; click into a field before typing numbers.

## modelling
- Without losing the settings: put a deformer (Bend, Shear, Bevel) under the shape in the Object Manager, then change it in the Attribute Manager. A bend needs enough segments in the shape.
- Generators work the other way round: drag the shape under Subdivision Surface to round it, a spline under Extrude to give it depth.
- Cut holes: several shapes under Boolean, set to Subtract. The first one in the list stays, those below it are cut away.
- Points, edges, polygons: select the shape, Make Editable (c), then the mode icons Points, Edges, Polygons.
- Click selects, shift+click adds, ctrl+click (cmd on a Mac) removes.
- Extrude (d), Inset (i), Bevel (m then s), Line Cut (k then k), Bridge (b): choose, drag in the view; exact values in the Attribute Manager. All are in the Mesh menu.
- Close a hole: Mesh > Add > Close Polygon Hole, point at its edge, click.
- Copy: hold ctrl (cmd on a Mac) while dragging an axis arrow.
- Careful: Make Editable removes the size settings for good; only undo brings them back.

## materials
- Material Manager: its icon beside the view, or shift+f2. Double-click an empty place in it, or +, makes a new material.
- Click the material: colour, roughness and so on are in the Attribute Manager. A double-click opens its editor.
- Use it: drag it from the Material Manager onto the object in the view or onto its name in the Object Manager. A tag appears behind the name; its settings decide how a picture lies on the shape.
- Ready-made ones: ball icon beside the + opens the Asset Browser. They load from the internet.
- Light: Create menu, Area Light, place and turn it like any object. Large lights give soft shadows.

## animation
- Time bar at the bottom. Drag the marker to the start, select the object, press the record button (f9). Drag the marker on, move the object, record again.
- Which values are recorded: position, scale and rotation buttons beside the record button.
- Any single value: click the circle beside its name in the Attribute Manager. A second click takes the key away.
- Autokeying (ctrl+f9, cmd on a Mac): the view gets a red frame and every change writes a key. It needs a first key made by hand.
- Length: the number fields at the ends of the time bar. f8 plays, f7 stops.
- ctrl+click in the lower half of the time ruler makes a key, dragging a key moves it.

## render
- Render Settings: icon at the top right, or Render menu. Output: Width, Height, Frame Range. Save: tick Save, File with folder and name, Format.
- Quick look in the view: cmd+r or ctrl+r. Finished picture: Render menu > Render in Picture Viewer (shift+r).
- The Picture Viewer shows progress, keeps earlier pictures under History and can save them (cmd+shift+s or ctrl+shift+s).
- Too grainy: Render Settings > Redshift, higher Bucket Quality. It takes longer.
- View from a camera: Create menu, Camera, then click the icon behind its name in the Object Manager; white means it is the one in use.
- Careful: closing the Picture Viewer stops the render. Without Save ticked the result is only there.
