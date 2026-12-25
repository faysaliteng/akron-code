---
id: godot
name: Godot
mac: Godot
win: Godot_v4.8-stable_win64.exe; Godot_v4.8-stable_mono_win64.exe; godot.exe
linux: Godot; Godot Engine; godot
sites:
about: game engine and editor for 2D and 3D
checked: 4.8, 2026-12-25
sources: https://docs.godotengine.org/en/stable/getting_started/introduction/first_look_at_the_editor.html, https://docs.godotengine.org/en/stable/getting_started/step_by_step/nodes_and_scenes.html, https://docs.godotengine.org/en/stable/getting_started/step_by_step/scripting_first_script.html, https://docs.godotengine.org/en/stable/getting_started/step_by_step/signals.html, https://docs.godotengine.org/en/stable/tutorials/editor/inspector_dock.html, https://docs.godotengine.org/en/stable/tutorials/editor/project_manager.html, https://docs.godotengine.org/en/stable/tutorials/animation/introduction.html, https://docs.godotengine.org/en/stable/tutorials/export/exporting_projects.html, https://github.com/godotengine/godot/blob/4.8-stable/editor/editor_node.cpp, https://github.com/godotengine/godot/blob/4.8-stable/editor/run/editor_run_bar.cpp, https://docs.godotengine.org/en/stable/tutorials/editor/script_editor.html, https://docs.godotengine.org/en/stable/tutorials/scripting/debug/overview_of_debugging_tools.html
---
- Start window: Create at the top left, name and folder, Create; an existing project opens with a double-click.
- 2D, 3D, Script and Game are the buttons at the top centre. Scene tree at the left, files below it, Inspector at the right.
- New scene: + in the scene tab bar, then 2D Scene, 3D Scene or User Interface in the Scene dock.
- Add a node: click its parent, the + at the top left of the Scene dock (cmd+a or ctrl+a), type the name, Create.
- Drag a picture from FileSystem into the 2D view: it becomes a Sprite2D. Drag a .tscn file onto a node to place that scene.
- Move, rotate, scale: buttons above the view (w, e, r), then drag the handles; q selects. Exact: Inspector > Transform, click the number, type, `return`; drag a number sideways to slide.
- Empty resource field in the Inspector (Mesh, Texture, Shape): click it or its arrow, New ... or Quick Load, or drop a file on it.
- Run: play button at the top right. Stop is beside it. The clapperboard runs only this scene.
- [mac] cmd+b runs, cmd+r runs this scene, cmd+period stops.
- [win] f5 runs, f6 runs this scene, f8 stops.
- Find any command: cmd+shift+p or ctrl+shift+p. Any file: cmd+p or ctrl+p.
- Save the scene: Scene > Save Scene (cmd+s or ctrl+s).
- Menu names here are English; in another language go by place, icon or shortcut.
- Careful: the first run asks for a main scene; Select Current is quickest. A physics body needs a CollisionShape child with a Shape set. The letters q, w, e, r choose tools only after a click into the view, not while a text field has the focus.

## scripts
- Attach: right-click the node > Attach Script, check the name, Create. The editor switches to Script by itself.
- Lines indent with tabs. Paste longer code in one piece, then look at the bar under the code: it counts errors and warnings. Click the error icon there, then an entry, to jump to its line.
- Values with @export in front show up in the Inspector and can be set there with the mouse.
- Signals (button pressed, body entered): select the node, Signals tab beside the Inspector, double-click the signal, pick the node with the script, Connect. The function is written into the script.
- Output and Debugger are at the bottom; cmd+j or ctrl+j shows or hides that panel. An error in Debugger opens its line with a double-click.
- Click just left of a line number to set a breakpoint (red dot); click it again to remove it.
- Find in all files: cmd+shift+f or ctrl+shift+f. Help on a class: hold cmd or ctrl and click its name.
- Back to the scene: 2D or 3D at the top centre.

## animation
- Add an AnimationPlayer to the scene and select it. The Animation panel opens at the bottom: Animation button > New..., type a name.
- Length: the number field at the right end of the panel's time bar. Loop: the arrows button beside it.
- Click in the time bar to choose the moment. Select the node to move, change it, then press the small key beside the property in the Inspector. The first time it asks to create the track: Create.
- In the 2D view the key button above the view keys position, rotation or scale, whichever is switched on beside it.
- Drag keys along the track to change timing; click one to edit its value in the Inspector.
- Play: buttons at the left of the panel; d plays, s stops while the panel has the focus.
- Autoplay on Load: the button beside the name of the animation. Otherwise a script must start it.
- Careful: the key buttons in the Inspector are there only while the Animation panel is open. The RESET animation holds the normal pose.

## export
- Project > Export > Add... > choose the platform. The preset opens at the right.
- Set the Export Path with its folder button, then Export Project at the bottom, choose the folder and the name.
- A red note at the bottom about missing export templates: they are a download (Editor > Manage Export Templates). Ask the user first.
- Main scene, window size and name: Project > Project Settings, search field at the top.
- Careful: Export With Debug is on at first; switch it off in the file window for the final version.
