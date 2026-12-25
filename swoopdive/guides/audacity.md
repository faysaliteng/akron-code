---
id: audacity
name: Audacity
mac: Audacity 4;Audacity
win: Audacity4.exe;audacity.exe
linux: Audacity; audacity
sites:
about: recording and editing sound, cutting, cleaning, fades, export to MP3 or WAV
checked: 4.0.2, 2026-12-25
sources: https://www.audacityteam.org/manual/shortcuts/, https://www.audacityteam.org/manual/bottom-toolbar/, https://www.audacityteam.org/manual/timeline/, https://www.audacityteam.org/manual/clips/split/, https://www.audacityteam.org/manual/clips/trim-and-stretch/, https://www.audacityteam.org/manual/clips/clip-gain/, https://www.audacityteam.org/manual/getting-started/export-your-audio/, https://www.audacityteam.org/manual/getting-started/save-your-project/, https://www.audacityteam.org/manual/menu-bar/export-menu/, https://manual.audacityteam.org/man/selection_toolbar.html
---
- [win] In the keys below read cmd as ctrl.
- Import sound: File > Import (cmd+shift+i), or drag the file into the window. File > Open starts a new project instead.
- Exact times: the bottom bar has Selection start, end and duration. Click a digit and type. They are grey until something is selected: drag a short piece over the wave first.
- Select: drag inside the wave for a time range; click the strip above the wave (clip header) for the whole clip; cmd+a for everything.
- Cut out: select, `delete`. The first time it asks: Leave gap, or Close gap so the rest moves up.
- Keep only the selection: cmd+t. Silence it: cmd+l. Undo: cmd+z.
- Split: choose the split tool (s) and click in the clip, or put the cursor there and press cmd+i.
- Move a clip: drag its header. Dropped on another clip it eats into that one.
- `space` plays and stops, `home` goes to the start. cmd+f shows the whole project, cmd+e the selection.
- Export: File > Export audio (cmd+shift+e): name, folder, format, then Export.
- cmd+s saves an Audacity project, not a sound file. The first time it asks cloud or computer: take computer.
- Careful: effects need a selection and work on nothing else.
- Careful: a dragged clip end only hides sound, pull it back out to get it again.
- Older version 3: Edit > Redo is ctrl+y, everything above is much the same.

## volume
- One clip: Clip envelope button in the tool bar, click the line in the wave for a point, drag the point up or down. A dip under speech needs four points.
- By an exact amount: select, Effect > Volume and compression > Amplify, type the dB or the New peak amplitude, Apply. Without Allow clipping it stops before distortion.
- Fade: drag over the first or last seconds (type the duration in the bottom bar), Effect > Fading > Fade In or Fade Out. No window opens, the selection sets the length.
- Same effect again on another place: cmd+r (win: ctrl+r).
- Hiss or hum: select half a second with only the noise, Effect > Noise removal and repair > Noise reduction, Get noise profile. Then select everything, open it again, apply. Listen, high values sound hollow.

## speed
- Drag the lower handle with the small clock at the end of a clip: longer is slower. The badge on the clip shows the percentage; click it and type an exact one.
- Pitch and speed in numbers: right-click the clip > Open pitch and speed dialog (cmd+shift+p, win: ctrl+shift+p).
- The upper handles only trim.

## export
- File > Export audio. Type at the top: full project, selected audio or loop region. Then file name, folder, format, channels, sample rate.
- Only a part: select it first, then choose selected audio.
- MP3 and WAV work at once. M4A and WMA need extra software: ask the user before adding anything.
