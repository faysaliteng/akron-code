---
id: reaper
name: REAPER
mac: REAPER
win: reaper.exe
linux: REAPER; reaper
sites:
about: multitrack recording, editing, mixing and rendering of sound
checked: 7.86, 2026-12-25
sources: https://www.reaper.fm/userguide.php, https://www.reaper.fm/userguide/ReaperUserGuide786c.pdf
---
- [win] In the keys below read cmd as ctrl, option as alt.
- New track: double-click the empty area at the left, or Track > Insert New Track (cmd+t).
- Sound file: click the track, put the cursor at the place, Insert > Media File. Or drag the file from Finder or Explorer onto a track.
- Exact time: double-click the time in the transport bar, or View > Go To > Jump To (cmd+j). Type 1:04 for a time, 33.1 for bar and beat, +2 or -2 to move from here, m2 for marker 2, `return`.
- Split: click the item, put the cursor there, s. A drag over the ruler and shift+s cuts at both ends.
- Trim: drag the left or right edge of an item. Move: drag its middle.
- Volume: drag the top edge of the item down; with shift held it goes above 0 dB. Track volume: the slider in its panel.
- Fade: drag the upper corner of an item inwards. Two items that overlap get a crossfade.
- Everything in numbers: double-click a sound item (or f2): Position, Length, Fade in, Fade out, Volume, Playback rate, Pitch. Apply, then OK.
- `space` plays and stops. cmd+z undoes.
- Export: File > Render (cmd+option+r).
- Any other command: Actions > Show action list, type in the filter box, double-click the hit.
- Careful: letters are commands. Click into a field before typing.
- Careful: with ripple editing on, deleting moves everything after it. The button is in the main tool bar.
- Careful: cmd+s saves the project, not a sound file.

## time
- Select a range: drag over the empty part of the tracks or the ruler. Exact: type start, end or length into the Selection fields of the transport bar.
- `escape` removes the selection. cmd+page_up zooms to it, cmd+page_down shows the whole project. w goes to the start.
- Markers: m sets one at the cursor, shift+m asks for a name. Keys 1 to 9 go to that marker, [ and ] go to the one before or after.
- Snapping: the magnet button in the tool bar switches it off for free placement.
- Put an item at an exact time: double-click it, type Position, OK. Or right-click it > Nudge/Set items, set Position.

## speed
- Double-click the item. Playback rate 2 is twice as fast, 0.5 half as fast. Preserve pitch when changing rate keeps the voice natural. Pitch is typed in semitones.
- Or hold option and drag the right edge of the item: it stretches instead of trimming.
- Tempo of the whole project: click the BPM field in the transport bar and type.

## export
- File > Render. Source: Master mix gives one file, stems give one for each track.
- Bounds: Entire project, or Time selection for a part, or Project regions.
- Directory: type the folder or use Browse. File name: type it without the ending.
- Output format: choose WAV, MP3, FLAC and so on, below it quality or bit depth. Then the Render button at the bottom.
- A window shows the progress and the level. Peaks above 0 dB mean distortion: lower the master slider and render again.
- Careful: muted tracks are not in the file, and a track on solo is the only one.

## scripting
- When the user asks for a script or the job cannot be done by hand: the Actions window also makes chains of actions (New action) and loads and runs ReaScript files.
