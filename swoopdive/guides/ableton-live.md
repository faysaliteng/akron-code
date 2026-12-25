---
id: ableton-live
name: Ableton Live
mac: Ableton Live 12 Suite;Ableton Live 12 Standard;Ableton Live 12 Intro;Ableton Live 12 Lite;Live
win: Ableton Live 12 Suite.exe;Ableton Live 12 Standard.exe;Ableton Live 12 Intro.exe;Ableton Live 12 Lite.exe
sites:
about: making music with loops, instruments and recordings, arranging, mixing
checked: 12.4.17, 2026-12-25
sources: https://www.ableton.com/en/manual/live-keyboard-shortcuts/, https://www.ableton.com/en/manual/arrangement-view/, https://www.ableton.com/en/manual/managing-files-and-sets/, https://www.ableton.com/en/manual/working-with-the-browser/, https://www.ableton.com/en/manual/mixing/, https://www.ableton.com/en/manual/audio-clips-tempo-and-warping/
---
- [win] In the keys below read cmd as ctrl, option as alt.
- Two views: Session (grid of clips) and Arrangement (time line). `tab` switches. Cut and arrange in Arrangement.
- Sound file: drag it from Finder or Explorer onto a track, or into the empty area under the tracks for a new one. Or click the place in an audio track, Create > Import Audio File.
- Sounds and instruments: browser at the left. Click its search field (cmd+f), type, `down`, `return` loads.
- New track: Create > Insert Audio Track (cmd+t) or Insert MIDI Track (cmd+shift+t).
- Tempo: click the number at the upper left, type, `return`.
- Exact place: click the first Arrangement Position field at the top, type bar, beat, sixteenth, `return`. The insert marker goes along.
- Split: click in the wave of the clip, Edit > Split (cmd+e).
- Move a clip by the coloured bar on top; the wave below only selects time. Drag the left or right end of the bar to trim.
- Play and stop: button at the top or `space`. shift+`space` goes on from where it stopped. `home` goes to the start.
- w shows the whole length, h the whole height; z zooms to the selection, x back.
- Export: File > Export Audio/Video (cmd+shift+r).
- Undo: cmd+z.
- Careful: with the computer keyboard as piano on (m), letters play notes instead. Press m to switch it off.
- Careful: clips started in Session silence the arrangement. Click Back to Arrangement at the top (f10).

## edit
- Unfold a track with the small triangle at its name (or u) to see the wave.
- Fades: with the track unfolded drag the small squares in the upper corners of the clip. For an exact range: drag over the time, Create > Create Fade (cmd+option+f). Over the border of two clips it makes a crossfade.
- One clip out of several: select the range, Edit > Consolidate (cmd+j).
- Time in the middle: select a range, Edit > Cut Time or Duplicate Time moves everything after it. cmd+i puts silence in.
- Loop: select a range, cmd+l.
- Clip settings: double-click the clip, the lower area shows Gain, Pitch and Warp. With Warp on the clip follows the tempo; off, it keeps its own speed.
- Volume curve: a shows automation. Choose Mixer and Track Volume in the track, click the line for points, drag them. a again hides it.
- Free placing without the grid: hold cmd (win: alt) while dragging, or cmd+4 switches the grid.

## mix
- Volume: drag the fader of the track, or click its number and type the dB. Pan is the round knob: drag up and down.
- The track button with its number switches the track off and on, S is solo (s).
- Effects: drag from the browser onto the track. They appear at the bottom from left to right; the round button in the title switches one off.
- cmd+r renames the chosen track or clip.

## export
- Only a part: select that time range in Arrangement first, it fills Render Start and Render Length.
- File > Export Audio/Video. Rendered Track: Main for the finished mix, All Individual Tracks for one file each.
- Check Render Start and Render Length: click the fields and type.
- Encode PCM gives WAV, AIFF or FLAC; Encode MP3 beside it gives an MP3. Export, then type name and folder.
- What is heard is what is written: solo and switched-off tracks count, and Session clips that are playing replace the arrangement.
- File > Collect All and Save gathers all used sounds in the project folder before it is moved elsewhere.
