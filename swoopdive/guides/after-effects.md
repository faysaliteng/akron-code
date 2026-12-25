---
id: after-effects
name: Adobe After Effects
mac: Adobe After Effects;Adobe After Effects 2025;Adobe After Effects 2026
win: AfterFX.exe
sites:
about: motion graphics, animated text, effects and compositing
checked: 26, 2026-12-25
sources: https://helpx.adobe.com/after-effects/desktop/get-started/keyboard-shortcuts/keyboard-shortcuts-reference.html, https://helpx.adobe.com/after-effects/desktop/work-with-compositions/composition-settings/composition-basics.html, https://helpx.adobe.com/after-effects/using/importing-interpreting-footage-items.html, https://helpx.adobe.com/after-effects/desktop/work-with-layers/select-and-arrange-layers/selecting-arranging-layers.html, https://helpx.adobe.com/after-effects/using/creating-editing-text-layers.html, https://helpx.adobe.com/after-effects/desktop/animate-in-after-effects/animation-keyframes/quick-apply.html, https://helpx.adobe.com/after-effects/using/keyframe-interpolation.html, https://helpx.adobe.com/ca/after-effects/using/setting-selecting-deleting-keyframes.html, https://helpx.adobe.com/ca/after-effects/using/previewing.html, https://helpx.adobe.com/after-effects/desktop/apply-effects-and-animation-presets/effects-and-animation-presets/effects-animation-presets-overview.html, https://helpx.adobe.com/after-effects/using/exporting-h264-from-the-after-effects-render-queue.html, https://helpx.adobe.com/after-effects/desktop/render-and-export/basics-of-rendering-and-exporting/basics-rendering-exporting.html
---
- [win] In the keys below read cmd as ctrl, option as alt.
- Everything happens in a composition: Composition > New Composition (cmd+n), type width, height, frame rate and duration, OK.
- Import: File > Import > File, or double-click the empty part of the Project panel; it lands there. Drag it from there into the timeline: it becomes a layer. Upper layers cover lower ones.
- Exact time: click the blue time at the upper left of the timeline, type, `return`. +20 goes 20 frames on. option+shift+j opens a box for it.
- Values: open the small triangle of a layer > Transform. Click a blue number and type, or drag it sideways.
- One value at once: click the layer, then p position, s scale, r rotation, t opacity, u all that is animated.
- Trim a layer: drag its ends. option+[ and option+] cut it to the current time. cmd+shift+d splits it there.
- Preview: `space` starts and stops. The first pass is slow, the green bar shows what is ready.
- Only a part: b sets the start of the work area, n its end.
- Search a command, effect or preset: Edit > Quick Apply.
- cmd+z undoes.
- Export: Composition > Add to Render Queue.
- Careful: letters act on the panel with the blue frame. Click the layer name first. While text is being typed letters are text.
- Careful: a new or changed composition is not a film yet, only rendering writes a file.

## animate
- Set the time to the start, open the value, click the stopwatch beside its name: the first key (diamond) is set. Go to another time, change the value: the next key sets itself.
- Drag diamonds in the timeline to change the timing. Click one and press `delete` to remove it.
- Smooth: drag a frame round the diamonds, right-click one > Keyframe Assistant > Easy Ease (f9).
- Fade in: opacity 0 at the start, 100 a second later.
- In the picture: Selection tool (v), drag the layer; its path shows as dots with handles.
- Careful: clicking the active stopwatch again deletes all keys of that value.
- [mac] f9 to f12 may belong to macOS; use the menu then.

## text
- Layer > New > Text (cmd+option+shift+t) and type, or Type tool in the bar at the top, click in the picture, type. Then click the Selection tool to finish.
- Change words: double-click the text layer. Font, size and colour: Character or Properties panel at the right.
- Moving letters: click the text layer, set the time, Effects & Presets panel, open Animation Presets > Text, double-click one.

## effects
- Click the layer, type the name in the search field of the Effects & Presets panel, double-click the hit. Without a chosen layer nothing happens.
- Its values are in the Effect Controls panel: click a number and type, or drag it.
- The small fx there switches it off, `delete` removes it.
- Same effect on another layer: click that layer, cmd+option+shift+e.

## export
- Click the composition, Composition > Add to Render Queue. In the Render Queue panel click the blue word at Output Module, Format H.264 for MP4, OK.
- Click the blue name at Output To, choose folder and name, Save. Then the Render button at the right.
- Only a part: click the blue word at Render Settings, Time Span, Work Area Only, OK.
- Composition > Add to Adobe Media Encoder Queue uses a second program with more formats; start the queue there.
