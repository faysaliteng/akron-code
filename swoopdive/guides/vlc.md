---
id: vlc
name: VLC media player
mac: VLC
win: vlc.exe
linux: VLC media player; VLC; vlc
sites:
about: playing nearly any video or sound file, subtitles, simple conversion
checked: 3.0.24, 2026-12-25
sources: https://docs.videolan.me/vlc-user/desktop/3.0/en/basic/media.html, https://docs.videolan.me/vlc-user/desktop/3.0/en/basic/playback.html, https://docs.videolan.me/vlc-user/desktop/3.0/en/basic/subtitles.html, https://docs.videolan.me/vlc-user/desktop/3.0/en/advanced/transcode/transcode_and_save.html, https://github.com/videolan/vlc/blob/3.0.x/src/libvlc-module.c, https://github.com/videolan/vlc/blob/3.0.x/modules/gui/macosx/VLCMainMenu.m, https://github.com/videolan/vlc/blob/3.0.x/modules/gui/qt/menus.cpp
---
- [mac] Open: File > Open File (cmd+o); cmd+shift+g there takes a typed path. Or drag the file onto the window.
- [win] Open: Media > Open File (ctrl+o), whole path in File name, `return`. Or drag the file onto the window.
- Play and pause: button at the lower left or `space`. Drag the long bar to seek, the slider at the right for volume.
- [mac] Exact time: Playback > Jump to Time (cmd+j), type 1:04 or 1:02:30 or plain seconds, OK.
- [win] Exact time: Playback > Jump to Specific Time (ctrl+t), type hours:minutes:seconds, Go.
- [mac] Jump 10 seconds: cmd+option+left or right; one minute: cmd+shift+left or right. cmd+left and cmd+right change the file.
- [win] Jump 10 seconds: alt+left or right; one minute: ctrl+left or right. p and n change the file.
- e shows the next single frame.
- [mac] Volume cmd+up, cmd+down; mute cmd+option+down; faster cmd+=, slower cmd+-; full screen cmd+f.
- [win] Volume ctrl+up, ctrl+down; mute m; faster +, slower -, normal =; full screen f.
- `escape` leaves full screen.
- [mac] Playlist: cmd+option+p, or the sidebar of the main window.
- [win] Playlist: View > Playlist (ctrl+l).
- In the playlist a double-click plays an entry; files can be dragged in.
- [mac] Still picture: Video > Snapshot (cmd+option+s).
- [win] Still picture: Video > Take Snapshot (shift+s).
- Pictures land in the Pictures folder.
- Careful: single letters are shortcuts. Click into a field before typing.
- Menu names differ in other languages.

## subtitles
- [mac] Load a file: Subtitles > Add Subtitle File. Choose or hide one: Subtitles > Subtitles Track, or s steps through them.
- [win] Load a file: Subtitle > Add Subtitle File. Choose or hide one: Subtitle > Sub Track, or v steps through them.
- Other language: Audio > Audio Track.
- [mac] l steps through the sound tracks. h and j shift late or early subtitles in small steps.
- [win] b steps through the sound tracks. g and h shift late or early subtitles in small steps.
- The new value shows on the picture for a moment.

## convert
- [mac] File > Convert / Stream (cmd+shift+s). Drop the file in or click Open media. Pick one in Choose Profile. Save as File, Browse, name and folder, then Go!
- [win] Media > Convert / Save (ctrl+r). Add, choose the file, Convert / Save. Pick a Profile, Browse beside Destination file, name with its ending, Start.
- For a normal MP4 take the profile with H.264 and MP4; for sound alone one that starts with Audio.
- The time bar of the main window runs while it converts. The file is ready when it has stopped.
- Careful: never give the name of the source file, it would be overwritten.
- Careful: VLC is no editor. Exact cuts belong in a video editor.
