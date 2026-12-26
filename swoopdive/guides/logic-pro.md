---
id: logic-pro
name: Logic Pro
mac: Logic Pro;Logic Pro X
win:
sites:
about: recording, arranging, mixing and exporting music on a Mac
checked: 13.0, 2026-12-25
sources: https://support.apple.com/guide/logicpro/main-window-tracks-and-various-editors-lgcpe8314fe2/13.0/mac/27, https://support.apple.com/guide/logicpro/global-commands-lgcp02bf31b6/13.0/mac/27, https://support.apple.com/guide/logicpro/tools-overview-lgcp9b92f74c/13.0/mac/27, https://support.apple.com/guide/logicpro/set-the-playhead-position-lgcp0f34ca7a/13.0/mac/27, https://support.apple.com/guide/logicpro/split-regions-lgcpf7c0e886/13.0/mac/27, https://support.apple.com/guide/logicpro/resize-regions-lgcpf7c0c964/13.0/mac/27, https://support.apple.com/guide/logicpro/import-media-files-lgcp71b8397b/13.0/mac/27, https://support.apple.com/guide/logicpro/create-tracks-lgcpff5da064/13.0/mac/27, https://support.apple.com/guide/logicpro/set-the-project-tempo-lgcpce0ff024/13.0/mac/27, https://support.apple.com/guide/logicpro/create-fades-on-audio-regions-lgcpf7c0ee6c/13.0/mac/27, https://support.apple.com/guide/logicpro/set-track-volume-levels-lgcp86b5c092/13.0/mac/27, https://support.apple.com/guide/logicpro/show-automation-curves-lgcpb1a3f099/13.0/mac/27, https://support.apple.com/guide/logicpro/add-automation-points-lgcpb1a3327b/13.0/mac/27, https://support.apple.com/guide/logicpro/bounce-a-project-to-an-audio-file-lgcp785a41c3/13.0/mac/27, https://support.apple.com/guide/logicpro/key-commands-overview-lgcp32e85cd9/13.0/mac/27
---
- New track: Add Tracks button above the track names (option+cmd+n), choose the kind, Create. Straight away: option+cmd+a audio, option+cmd+s instrument.
- Sound or MIDI file: File > Import > Other (cmd+i), choose the file, Import. Or drag it from Finder onto a track or the empty area below.
- Exact place: double-click the position numbers in the display at the top centre, type, `return` (or key / for the same). By eye: click the lower half of the ruler.
- Tempo: small arrow in that display > Beats & Project, double-click the tempo, type.
- Split: click the region, playhead at the place, Edit > Split > Regions at Playhead (cmd+t). By eye: Scissors tool, hold the button on the region, the tag shows the place, let go there. cmd+j joins.
- Trim: drag the lower left or right edge of a region; cmd+[ and cmd+] cut it to the playhead. Move: drag its middle.
- Tools: t opens the tool menu above the tracks; click one. The second menu beside it is for clicks with cmd held.
- `space` plays and stops, cmd+z undoes, cmd+s saves.
- Export the song: File > Bounce > Project or Section.
- Find a key: hold ctrl while choosing a menu entry, or Logic Pro > Key Commands > Edit Assignments (option+k), which has a search field.
- Careful: single letters are commands. Click into a field before typing.
- Careful: cutting through notes brings a box: Keep leaves them whole, Shorten cuts them off, Split makes two.
- Careful: the first sound file in an empty project may set the tempo.

## mix
- Volume: drag the slider beside the track name, left is quieter; option+click puts it back to 0 dB. If it is missing, make the track names wider. x shows the mixer with its faders.
- Fade: Fade tool from the tool menu, drag over the start or end of a sound region; over the joint of two it makes a crossfade.
- Exact fade: click the region, in the inspector at the left double-click the number at Fade In or Fade Out, type.
- Changes over time: Mix > Show Automation (a), choose Volume in the small menu of the track. Click the line for points, drag them up or down.
- Fades only show when the track is zoomed in enough.

## export
- File > Bounce > Project or Section. At the left tick the kinds: uncompressed for WAV or AIFF, MP3, M4A. Click a line there to see its settings.
- Start and End: click a number and type. Mode Offline is usually faster than playing it through. Include Audio Tail keeps the last echo.
- Normalize: Overload Protection Only lowers just what is too loud.
- Bounce, then type the name, choose the folder, Bounce again.
- Careful: with the cycle on (yellow bar in the ruler) only that part is written. Click the bar to switch it off.
- Each track as its own file: shift+cmd+e.
- Careful: muted tracks are not in the file. Look at the m and s buttons first.
