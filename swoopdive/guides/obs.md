---
id: obs
name: OBS Studio
mac: OBS;OBS Studio
win: obs64.exe
linux: OBS Studio; OBS; obs
sites:
about: recording and streaming the screen, windows, camera and sound
checked: 33.0.3, 2026-12-25
sources: https://obsproject.com/kb/quick-start-guide, https://obsproject.com/kb/obs-studio-overview, https://obsproject.com/kb/keyboard-shortcuts, https://obsproject.com/kb/standard-recording-output-guide, https://obsproject.com/kb/hybrid-mp4, https://obsproject.com/kb/media-sources, https://obsproject.com/kb/macos-permissions-guide, https://github.com/obsproject/obs-studio/blob/master/frontend/data/locale/en-US.ini
---
- The bottom row has five boxes: Scenes, Sources, Audio Mixer, Scene Transitions, Controls. The big picture above is what gets recorded.
- Record: Start Recording in Controls, the same button stops. A pause button appears beside it when the format allows it.
- What is recorded: + under Sources, choose a kind, name it, OK, pick screen or window in the next box, OK. A black picture means no source, or a hidden one (eye icon).
- Fill the picture: click the source, Edit > Transform > Fit to Screen (cmd+f, win: ctrl+f).
- Where the file goes: Settings in Controls > Output: type the Recording Path, choose Recording Format, OK. Do it before recording.
- Finished files: File > Show Recordings opens the folder.
- Sound: Audio Mixer has a slider and a speaker button for each source. The bars must move while there is sound.
- Settings close with OK; Cancel throws the changes away.
- Undo: Edit > Undo (cmd+z, win: ctrl+z).
- Careful: Start Streaming goes live to the public. Only on a clear request.
- Careful: cmd+s or ctrl+s does not save, it stretches the chosen source.
- Careful: starting and stopping have no shortcut until one is set in Settings > Hotkeys.
- Boxes that come up: the Auto-Configuration Wizard at the first start (Cancel is fine), "OBS is already running" (use the window that is open), "Active Outputs" when closing while it still records.
- [mac] Screen, camera and microphone need permission: OBS Studio menu > Review App Permissions. That belongs to the user.
- Menu names differ in other languages.

## sources
- [mac] Whole screen, window or program: macOS Screen Capture. Camera: Video Capture Device.
- [win] Whole screen: Display Capture. One window: Window Capture. Game: Game Capture. Camera: Video Capture Device.
- [linux] Whole screen: Screen Capture. One window: Window Capture. Camera: Video Capture Device (V4L2).
- Film or sound file: Media Source, Browse for the file; Loop repeats it. Picture: Image. Words: Text.
- The list is a stack: the upper source covers the lower. Drag the names to change the order.
- Move: drag the source in the picture. Size: drag a red corner. Crop: hold option (win: alt) and drag an edge. Shift while dragging a corner stretches.
- Exact place and size: click the source, Edit > Transform > Edit Transform (cmd+e, win: ctrl+e), type Position, Size and Crop.
- Whole picture smaller or bigger than the frame: Edit > Transform > Fit to Screen, or Reset Transform for its real size.
- Double-click a source for its settings; right-click > Filters for effects such as Chroma Key or Noise Suppression.
- The lock icon keeps a source in place, the eye hides it. `delete` removes the chosen source after a question.

## output
- Settings > Output, Output Mode Simple: Recording Path, Recording Quality, Recording Format. Advanced has a Recording tab with more.
- Hybrid MP4, Hybrid MOV and MKV survive a crash; plain MP4 can be lost when the program stops badly.
- MKV into MP4: File > Remux Recordings, click the empty cell, choose the file, Remux. Quality stays the same.
- Settings > Video: Base (Canvas) Resolution is the size of the work area, Output (Scaled) Resolution the size of the file, FPS beside it.
- Settings > Audio: choose Desktop Audio and Mic devices.
- Settings > Advanced > Recording: Filename Formatting sets the pattern of the names. A name for one file is given afterwards in the folder.
- Settings > Hotkeys: click the field at Start Recording or Stop Recording, press the keys, OK.
- Video settings are locked while a recording or stream runs: stop it first.

## scenes
- + under Scenes makes a scene with its own sources; click a scene to show it. During a recording the change is in the film.
- Scene Transitions: choose Fade or Cut and set Duration.
- Studio Mode (Controls): left is prepared, right is live. The Transition button in the middle brings the left one over.
- Start Virtual Camera (Controls) offers the picture as a camera to call programs; the same button stops it.
