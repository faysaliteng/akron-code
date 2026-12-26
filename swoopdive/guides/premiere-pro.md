---
id: premiere-pro
name: Adobe Premiere
mac: Adobe Premiere;Adobe Premiere Pro;Adobe Premiere Pro 2025;Adobe Premiere Pro 2026;Adobe Premiere 2026
win: Adobe Premiere Pro.exe;Adobe Premiere.exe
sites:
about: professional video editing, titles, sound and export (until 2026 named Premiere Pro)
checked: 26 and 27, 2026-12-25
sources: https://helpx.adobe.com/premiere/desktop/get-started/keyboard-shortcuts/default-keyboard-shortcuts.html, https://helpx.adobe.com/premiere/desktop/edit-projects/change-clip-sequence/navigate-sequences-in-the-timeline.html, https://helpx.adobe.com/premiere/desktop/organize-media/apply-labeling/enter-timecode.html, https://helpx.adobe.com/premiere/desktop/edit-projects/trim-clips/cut-clips.html, https://helpx.adobe.com/premiere/desktop/edit-projects/change-clip-sequence/create-a-sequence.html, https://helpx.adobe.com/premiere/desktop/edit-projects/trim-clips/perform-ripple-edits.html, https://helpx.adobe.com/premiere/desktop/edit-projects/change-clip-speed/change-clip-speed-using-the-speedduration-option.html, https://helpx.adobe.com/premiere/desktop/add-text-images/stylize-text/create-titles.html, https://helpx.adobe.com/premiere/desktop/add-video-effects/apply-video-transitions/set-and-apply-default-transitions.html, https://helpx.adobe.com/ie/premiere-pro/using/adjusting-volume-levels.html, https://helpx.adobe.com/premiere/desktop/add-audio-effects/apply-audio-transitions/audio-crossfade-transitions.html, https://helpx.adobe.com/premiere/desktop/render-and-export/export-files/export-video.html, https://helpx.adobe.com/premiere/desktop/render-and-export/export-files/quickly-export-a-video-file.html
---
- [win] In the keys below read cmd as ctrl, option as alt.
- Import, Edit, Export are three tabs at the upper left. Cut in Edit.
- Import: File > Import (cmd+i), choose the file; it lands in the Project panel. Or drag files from Finder or Explorer into that panel.
- First clip: right-click it in the Project panel > New Sequence From Clip, so size and frame rate fit. More clips: drag them into the timeline.
- Exact time: click the blue time at the upper left of the timeline, type, `return`. Colons are not needed, a dot stands for one: `10.` is ten seconds. +50 or -5 moves by frames.
- Cut: Razor tool in the Tools panel (c), click in the clip, then Selection tool (v). Or Sequence > Add Edit (cmd+k) at the playhead.
- Trim: drag a clip edge with the Selection tool.
- Remove and close the hole: click the clip, Edit > Ripple Delete. Plain `delete` leaves a hole: click the hole, `delete`.
- `space` plays, `up` and `down` jump between cuts, cmd+z undoes, cmd+s saves.
- Export: Export tab, or Quick Export at the upper right.
- Find a command and its key: Keyboard Shortcuts window (cmd+option+k) has a search field.
- Careful: keys go to the panel with the blue frame. Click an empty place of the timeline first.
- Careful: "Clip Mismatch Warning": Change sequence settings for the first clip, Keep existing settings later.
- Careful: while the Type tool is on, letters are text.

## titles
- Playhead at the place, Type tool in the Tools panel (T symbol), click in the Program Monitor, type. A text clip appears on an upper track.
- Then Selection tool (v): drag the text in the picture to its place, drag the clip end in the timeline for its length.
- Font, size, colour, position: click the text clip, Properties panel at the right (older: Essential Graphics, Edit).
- Ready designs: Window > Graphics Templates (older: Essential Graphics, Browse), drag one onto the timeline.

## transitions
- Effects panel, type a name such as Cross Dissolve into its search field, drag it onto the cut. Standard one: click the cut, cmd+d. For sound cmd+shift+d.
- All cuts at once: select the clips, shift+d.
- Fade from or to black: put it on the outer end of the first or last clip.
- Length: drag its end in the timeline, or double-click it and type the time.
- Careful: it needs spare material beyond the cut. Trim both clips a little if it will not fit.

## audio
- Volume: drag the thin line in the sound clip up or down. No line to see: double-click the empty part of the track header to make the track higher.
- Exact: click the clip, Clip > Audio Options > Audio Gain (g). Set Gain to a value, or Adjust Gain by, or Normalize All Peaks to, OK.
- Fade in or out: Effects panel, Constant Power, drag it onto the start or end of the sound clip, drag its edge for the length.

## speed
- Right-click the clip > Speed/Duration (cmd+r). Type the percentage: 200 is twice as fast. Tick the ripple choice so that later clips move along, and the one for backwards when wanted. OK.
- The option about pitch keeps voices natural; its name differs between versions.

## export
- Click the timeline, Export tab (or File > Export > Media, cmd+m). At the left keep only Media File on.
- Type File Name, click the blue Location and choose the folder, Format H.264, Preset Match Source, then Export at the lower right.
- Only a part: Range below the picture.
- Quick: Quick Export at the upper right, click the name, choose folder and name, preset, Export.
- Send to Media Encoder opens a second program, where the queue must be started.
- Careful: the other entries at the left (YouTube and so on) send the film out.
