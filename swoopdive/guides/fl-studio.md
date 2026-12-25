---
id: fl-studio
name: FL Studio
mac: FL Studio;FL Studio 2024;FL Studio 2025;FL Studio 2026
win: FL64.exe;FL.exe
sites:
about: making beats and songs with patterns, a playlist, piano roll and mixer
checked: 26.2, 2026-12-25
sources: https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/basics_shortcuts.htm, https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/playlist.htm, https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/channelrack.htm, https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/mixer.htm, https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/toolbar_panels.htm, https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/menu_file.htm, https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_save_export.htm, https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/playlist_automationclip.htm
---
- [win] In the keys below read cmd as ctrl, option as alt.
- Windows inside: f5 Playlist (the song), f6 Channel Rack (beats), f7 Piano roll (notes), f9 Mixer; the same key hides them. f12 closes them all.
- Pat/Song switch beside the play button (l): Pat plays one pattern, Song the whole Playlist.
- Beat: in the Channel Rack click the step buttons in the row of a sound; right-click clears a step.
- Song: in the Playlist drag a pattern from the Picker panel (option+p shows it) into a track. Right-click deletes a clip, so do not look for a menu there.
- Sound file: drag it from Finder, Explorer or the Browser onto a Playlist track.
- Tempo: right-click the big number at the top > Type in value, type, `return`. Dragging it works as well.
- Place in the song: click the ruler of the Playlist, or drag the song position slider at the top.
- Play and stop: `space` or the button; cmd+`space` pauses (macOS may take that key for Spotlight).
- The hint bar at the upper left names what is under the pointer and shows its value.
- Export: File > Export > Wave file (cmd+r) or MP3 file (cmd+shift+r).
- Careful: cmd+n saves a numbered new version, it does not start a new project. That is File > New.
- Careful: cmd+z undoes the last step and, pressed again, does it again. Step back further with cmd+option+z.
- Careful: with typing keyboard to piano on (cmd+t), letters play notes.

## playlist
- Tools in the bar at its top: draw p, paint b, delete d, mute t, slip s, slice c, select e, zoom z, playback y.
- Cut a clip: slice tool, hold and drag down through it at the place. Then draw tool, right-click the unwanted part.
- Move: drag with the draw tool. Shorten: drag its right end. Copy: shift+drag. cmd+b repeats the selection to the right.
- Longer or shorter without cutting: Stretch button in the bar of the Playlist (shift+m), then drag the end.
- Free placing: hold option (win: alt) while dragging, or choose none in the snap menu.
- Fades: shift+f shows them on sound clips, drag the handles in the corners.
- shift+4 shows the whole song, page_up and page_down zoom.

## notes
- Right-click a sound in the Channel Rack > Piano roll. Draw tool (p): click places a note, drag its right end for the length, right-click deletes.
- Loudness of the notes: drag the small bars at the bottom.
- Double-click a note for exact values.
- Changes are in the pattern, so they show at every place where the pattern stands in the song.

## mix
- Mixer (f9): drag the fader of a track up or down, the value shows in the hint bar. s plays only this track.
- A sound reaches a mixer track by its number beside the name in the Channel Rack: drag the number up or down.
- Effects: click the mixer track, then a slot at the right, choose from the list.
- Changing volume over time: right-click the fader > Create automation clip. A line appears in the Playlist: right-click in it adds a point, drag it. Right-click a point > Type in value for an exact one, 0 to 1.

## export
- Switch to Song first, or only one pattern is written. Only a part: hold cmd and drag along the ruler of the Playlist first.
- File > Export > Wave file: folder and name in the file window, Save. In the next window: Mode Full song, Tail Leave remainder keeps the echo, tick WAV, MP3 or FLAC, then Start.
- While it runs the same button is called Abort: leave it alone.
- File > Export > Zipped loop package keeps the project with all its sounds.
