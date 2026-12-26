---
id: roblox
name: Roblox Studio
mac: RobloxStudio; Roblox Studio
win: RobloxStudioBeta.exe; RobloxStudio.exe
sites:
about: building and testing Roblox games
checked: documentation of 2026-12-24, 2026-12-25
sources: https://github.com/Roblox/creator-docs/blob/main/content/en-us/studio/overview.md, https://github.com/Roblox/creator-docs/blob/main/content/en-us/studio/testing-modes.md, https://github.com/Roblox/creator-docs/blob/main/content/en-us/studio/explorer.md, https://github.com/Roblox/creator-docs/blob/main/content/en-us/studio/properties.md, https://github.com/Roblox/creator-docs/blob/main/content/en-us/parts/index.md, https://github.com/Roblox/creator-docs/blob/main/content/en-us/studio/script-editor.md, https://github.com/Roblox/creator-docs/blob/main/content/en-us/studio/output.md, https://github.com/Roblox/creator-docs/blob/main/content/en-us/studio/terrain-editor.md, https://github.com/Roblox/creator-docs/blob/main/content/en-us/animation/editor.md, https://github.com/Roblox/creator-docs/blob/main/content/en-us/production/publishing/publish-games-and-places.md
---
- Start: Open a Template > Baseplate.
- Explorer lists every object, Properties its settings. Missing? Window menu.
- Tabs Home, Model, Avatar, UI, Script at the top change the toolbar below them.
- Add a block: Home or Model tab > Part. The small corner arrow on that button offers Sphere, Wedge, Cylinder.
- Add anything else: point at the parent in Explorer, click the + that appears, type the name, click it.
- Move, Scale, Rotate: buttons in Home or Model (2, 3, 4), then drag the arrow, ball or ring. A number appears at the end of the drag: click it and type the exact value.
- Exact: Properties > Size, Position or Orientation, type `x, y, z`, `return`. Filter field at the top of Properties.
- Step size of dragging: the stud and degree fields in the toolbar; hold shift to switch it off for one drag.
- Look: Color and Material buttons, corner arrow for the choice.
- Anchor button: without it a part falls when the game runs.
- Group: cmd+g or ctrl+g. Duplicate: cmd+d or ctrl+d. Click what is behind: alt+click (option on a Mac).
- View: right-drag looks around, w, a, s, d, q, e fly, f goes to the selection, wheel zooms.
- Try it: mode menu and Play at the upper left (f5). Stop: shift+f5.
- Menu names here are English; in another language go by place, icon or shortcut.
- Careful: everything built while a test runs is gone after Stop. Look for the Stop button before you build. File > Publish puts the game on Roblox's servers: ask the user first.

## scripts
- Add: point at the part (or ServerScriptService) in Explorer, +, Script. It opens; later a double-click in Explorer opens it.
- Return to the view: the tab of the place above the editor.
- Messages of print and errors: Output window (Script tab, or Window menu). Its ... menu > Show Source adds script name and line number.
- Mistakes before running: Analysis button in the Script tab lists errors and warnings.
- Find: cmd+f or ctrl+f; in all scripts cmd+shift+f or ctrl+shift+f.
- Script runs on the server, LocalScript on the player's side. In a test the Client/Server switch at the top changes which side you see: blue border is the client, green the server.
- Only when the user asks for a script or the job cannot be done by hand: the command bar of the Script tab changes the open place at once.

## terrain
- Open: Home tab > Terrain Editor, or Window > 3D.
- Whole landscape: Create tab > Generate, choose size and biomes, Generate.
- By hand: Edit tab > Draw, Sculpt, Smooth, Flatten or Paint, set brush size and strength with the sliders, then drag over the ground.
- While sculpting ctrl (cmd on a Mac) digs instead of raising, shift smooths.
- Water: Edit tab > Sea Level, set the size and position of the region. Other ground: Paint, choose the material, drag.
- Careful: Clear in the Create tab removes all terrain.

## animation
- A figure is needed: Avatar tab > Rig Generator. Then Avatar tab > Animation Editor, click the figure, type a name.
- Drag the scrubber in the time bar to a moment, click a limb in the view, drag its rings or arrows (r switches between turning and moving). The key appears by itself.
- Length: the right box of the time display above the bar; it starts with 1 second at 30 frames.
- Right-click the time bar > Add Keyframe Here. Right-click a key for its easing. Drag keys to change the timing.
- `space` plays. The Looping button is beside the play buttons.
- Save: ... button beside the play buttons > Save. That keeps it in this place only. Publishing it to Roblox: ask the user first.
