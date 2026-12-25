---
id: unity
name: Unity
mac: Unity
win: Unity.exe
sites:
about: game engine and editor for 2D, 3D and mobile
checked: 6.7 (6000.7), 2026-12-25
sources: https://docs.unity.com/en-us/engine/6000.7/manual/unity-editor/editor-windows-views-reference/game-view, https://docs.unity.com/en-us/engine/6000.7/manual/building-and-publishing/build-settings/build-profiles, https://docs.unity.com/en-us/engine/6000.7/manual/working-with-gameobjects/gameobject-fundamentals/primitive-objects, https://docs.unity.com/en-us/engine/6000.7/manual/working-with-scenes/scenes-manage-gameobjects/positioning-game-objects, https://docs.unity.com/en-us/engine/6000.7/manual/unity-editor/editor-windows-views-reference/using-the-scene-view/scene-view-navigation, https://docs.unity.com/en-us/engine/6000.7/manual/working-with-gameobjects/unity-components/using-components, https://docs.unity.com/en-us/engine/6000.7/manual/working-with-gameobjects/unity-components/inspector-manage-components/inspector-numeric-fields, https://docs.unity.com/en-us/engine/6000.7/manual/unity-editor/editor-windows-views-reference/hierarchy-window/hierarchy, https://docs.unity.com/en-us/engine/6000.7/manual/unity-editor/editor-windows-views-reference/project-view, https://docs.unity.com/en-us/engine/6000.7/manual/unity-editor/editor-navigating-managing/saving, https://docs.unity.com/en-us/engine/6000.7/manual/scripting/get-started/creating-scripts, https://docs.unity.com/en-us/engine/6000.7/manual/materials-and-shaders/materials/create-material, https://docs.unity.com/en-us/engine/6000.7/manual/animation-section/animation-mecanim/animation-clips/animation-editor-guide/animeditor-animating-agame-object, https://docs.unity3d.com/6000.7/Documentation/Manual/naming-scripts.html, https://docs.unity3d.com/6000.7/Documentation/Manual/urp/lit-shader.html, https://docs.unity3d.com/6000.7/Documentation/Manual/shader-error.html, https://docs.unity3d.com/6000.7/Documentation/Manual/create-build-profile.html, https://docs.unity3d.com/6000.7/Documentation/Manual/build-profile-scene-list.html, https://docs.unity3d.com/6000.7/Documentation/Manual/Console.html
---
- Hierarchy (left) lists the scene, Inspector (right) the settings of what is selected, Project (bottom) the files.
- Add: GameObject menu > 3D Object > Cube, Sphere, Plane ... or the same menu by right-clicking in the Hierarchy.
- Move, rotate, scale: Tools overlay in the Scene view (w, e, r), then drag an arrow, ring or box handle. Exact: Inspector > Transform, click the field, type (2+3 or 10/4 is worked out), `return`.
- See the selected object: pointer over the Scene view, f.
- Look around: drag with q pans; alt+drag turns (option on a Mac); wheel zooms; right button held + w, a, s, d flies.
- Give it a function: Inspector > Add Component, type the name, click it.
- Fill a reference field: drag the object or file onto it, or click the small circle at its right and pick.
- Parent: drag one name onto another in the Hierarchy.
- Prefab: drag the object from the Hierarchy into the Project window.
- Try it: the Play triangle at the top centre, again to stop.
- Save: File > Save (cmd+s or ctrl+s) keeps the scene and the project settings.
- Any menu command: cmd+k or ctrl+k, type m: and the words, `return`.
- Menu names here are English; in another language go by place, icon or shortcut.
- Careful: everything changed while Play is on is lost when it stops; look at the Play button first. The rest of the window is darker in Play. Asset settings count only after Apply at the bottom of the Inspector. Red lines in the Console (Window > General > Console) from scripts block Play.

## scripts
- Create: click the folder in the Project window, then + in that window's toolbar > Scripting (or Assets > Create > Scripting), choose the MonoBehaviour kind, type the name at once, `return`.
- A double-click opens it in the outside code editor. After saving there, come back to Unity and wait until it has compiled.
- Attach: drag the script file onto the object in the Hierarchy, or onto the Inspector.
- Public fields appear in the Inspector; the value set there wins over the one in the code.
- Mistakes: Console window, double-click the red line to open the place. Clear leaves compiler errors standing.
- Output of Debug.Log is in the Console too. Collapse joins equal lines, Error Pause stops the game at an error.
- Careful: keep the class name the same as the file name. With several classes in one file Unity takes the one named like the file.

## materials
- Create: right-click in the Project window > Create > Material, name it.
- Click it, then in the Inspector: colour swatch and picture slot beside Base Map, sliders for Metallic and Smoothness. A picture can be dragged from the Project window onto the slot.
- Use it: select the object, find its Mesh Renderer in the Inspector, and drag the material from the Project window into the field under Materials.
- The Shader menu at the top of the Inspector changes its kind. See-through: Surface Type > Transparent.
- Pictures: drag them from a folder of the computer into the Project window. For a 2D game set Texture Type to Sprite (2D and UI), then Apply.
- Bright pink objects: the shader has an error or is not supported by the project. Choose another in the Shader menu.

## animation
- Select the object, Window > Animation > Animation. Press Create in the middle of that window and save the clip in Assets.
- Press the red record button. Drag the white line in the time bar to a moment, then move the object or change a value in the Inspector: a key appears. Next moment, next change.
- Press record again to stop, or later changes become keys as well.
- Without recording: Add Property at the left, choose the value; then set keys by hand.
- Another clip for the same object: the clip menu under the playback buttons > Create New Clip.
- The Play button inside the Animation window previews; the one at the top starts the game.
- Time reads seconds:frames, so 1:30 is one second and 30 frames.
- Careful: a new clip also makes an Animator Controller and puts an Animator on the object. Both are needed, so leave them.

## build
- File > Build Profiles. Choose a profile at the left, or Add Build Profile, pick the platform, name it, Add Build Profile. Switch Profile makes it the active one.
- Scene List: open the scene, then Add Open Scenes, or drag scenes in from the Project window. Drag to change the order, the first one starts. A cleared checkbox leaves a scene out.
- Build asks for a folder; Build and Run also starts the result. Both buttons show only for the active profile.
- Name, icon and window size: Edit > Project Settings > Player.
- Install with Unity Hub beside a platform means a download: ask the user first.
- Careful: switching the platform imports all files again and can take long. Build only in Edit mode, not while Play is on.
