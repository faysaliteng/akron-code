---
id: final-cut-pro
name: Final Cut Pro
mac: Final Cut Pro
win:
sites:
about: video editing on a Mac with a magnetic timeline, titles, sound and export
checked: 13.0, 2026-12-25
sources: https://support.apple.com/guide/final-cut-pro/import-from-your-mac-or-storage-device-ver418155a4/13.0/mac/27, https://support.apple.com/guide/final-cut-pro/append-clips-to-your-project-ver7a77f584/13.0/mac/27, https://support.apple.com/guide/final-cut-pro/navigate-using-timecode-ver1632d762/13.0/mac/27, https://support.apple.com/guide/final-cut-pro/cut-clips-in-two-ver4e30479/13.0/mac/27, https://support.apple.com/guide/final-cut-pro/add-titles-ver4e3251c/13.0/mac/27, https://support.apple.com/guide/final-cut-pro/quickly-add-a-transition-keyboard-shortcut-ver2da68cd23/13.0/mac/27, https://support.apple.com/guide/final-cut-pro/adjust-transitions-in-the-timeline-vercf3c662c/13.0/mac/27, https://support.apple.com/guide/final-cut-pro/change-clip-speed-ver40b00150/13.0/mac/27, https://support.apple.com/guide/final-cut-pro/adjust-volume-verc1fabb77/13.0/mac/27, https://support.apple.com/guide/final-cut-pro/fade-audio-in-and-out-ver39580fed/13.0/mac/27, https://support.apple.com/guide/final-cut-pro/export-final-mastering-files-ver0192a47b8/13.0/mac/27, https://support.apple.com/guide/final-cut-pro/keyboard-shortcuts-ver90ba5929/13.0/mac/27
---
- Import: Import Media button at the left of the toolbar (cmd+i). Find the file in the list below, choose the event at the right, Import Selected. Or drag files from Finder onto the event or into the timeline.
- New project: File > New > Project (cmd+n), name, OK. Everything saves itself.
- Add clips: click the clip in the browser, then the Append button at the upper left of the timeline (e): it goes to the end. w inserts at the playhead, q lays it above.
- Exact time: click the numbers below the viewer (ctrl+p), type digits without colons, `return`. `3.` is three seconds. +, - and digits move from here.
- Cut: Tools menu at the upper left of the timeline > Blade (b), click in the clip, then Select (a). Or cmd+b at the playhead, shift+cmd+b through all layers.
- Trim: drag a clip edge. option+[ and option+] trim start and end to the playhead.
- Remove: click the clip, `delete`; the rest closes up. shift+`delete` leaves a gap.
- shift+z shows everything, `home` and `end` jump, `space` plays, cmd+z undoes.
- Export: Share button at the upper right > Export File (cmd+e).
- Find any command: Final Cut Pro > Command Sets > Customize (option+cmd+k) has a search field and shows the key.
- Careful: cuts and pastes happen under the skimmer (thin line at the pointer), not at the playhead, while skimming is on. s switches it off.
- Careful: keys depend on the active panel. cmd+2 goes to the timeline, cmd+1 to the browser. While a title is being typed letters are text.

## titles
- Put the playhead at the place. Titles and Generators button at the upper left (option+cmd+1), Titles, double-click one: it sits above the picture at the playhead.
- Quick: ctrl+t plain title, ctrl+shift+t lower third.
- Text: click the title in the timeline, playhead over it, double-click the words in the viewer and type; cmd+return ends typing. Font, size and colour are in the inspector (cmd+4).
- Length: drag its right edge, or click it, ctrl+d, type the time, `return`.
- Move: drag it in the timeline.

## transitions
- Click the edge between two clips, cmd+t adds a cross dissolve. A whole clip selected gets one at both ends.
- Others: Transitions button at the upper right of the timeline (ctrl+cmd+5), drag one onto the cut.
- Length: click the transition, ctrl+d, type, `return`. Or drag one of its ends.
- Fade from or to black: click the outer edge of the first or last clip, cmd+t.
- Careful: it needs spare picture beyond the cut. Red edge means there is none: trim the clip a little first.

## audio
- Volume: drag the line across the wave up or down, the dB shows. Exact: click the clip, inspector (cmd+4) > Audio, type into Volume; or Modify > Adjust Volume > Absolute (ctrl+option+l), type, `return`.
- Fades: point at the sound part, drag the handle at the upper left or right corner of the wave inwards. Or Modify > Adjust Audio Fades > Apply Fades.
- Crossfade of sound only: option+t at the chosen cut.

## speed
- Click the clip, Retime menu below the viewer > Slow or Fast and a value.
- Exact: Retime > Custom, Rate, type the percentage, `return`. Reverse is there as well. Ripple off keeps later clips in place.
- By hand: Retime > Show Retime Editor (cmd+r), drag the handle at the end of the bar above the clip.
- Back to normal: option+cmd+r. Preserve Pitch is in the same menu.

## export
- Only a part: put the playhead, i at the start, o at the end. A selected clip alone is not enough.
- Share button > Export File: Settings, choose Format and Resolution, Next, type name and folder (shift+cmd+g for a typed path), Save.
- Renaming the title in the Info part does not rename the file.
- It runs in the background: Window > Background Tasks (cmd+9) shows the progress, a notice comes at the end. Only then use the file.
- Working with small proxy files: View > Optimized/Original before the export.
