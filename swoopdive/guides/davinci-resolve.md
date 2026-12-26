---
id: davinci-resolve
name: DaVinci Resolve
mac: DaVinci Resolve;DaVinci Resolve Studio
win: Resolve.exe
sites:
about: video editing, colour, effects, sound and delivery
checked: 21, 2026-12-25
sources: https://documents.blackmagicdesign.com/UserManuals/DaVinci_Resolve_21_Reference_Manual.pdf, https://www.blackmagicdesign.com/support/family/davinci-resolve-and-fusion
---
- [win] In the keys below read cmd as ctrl, option as alt.
- Pages are the buttons at the bottom: Media, Cut, Edit, Fusion, Color, Fairlight, Deliver. Do normal editing on Edit.
- Import: button Import Media above the Media Pool, or right-click in it > Import Media (cmd+i). A box about the frame rate of the first clip: Change is normally right.
- Timeline: File > New Timeline (cmd+n), name, Create. Or drag the first clip into the empty timeline.
- Add clips: drag from the Media Pool; shift+f12 puts the selected clip at the end, f9 inserts it at the playhead.
- Exact time: click the timecode at the upper right of the viewer (or =), type digits without colons, `return`. A dot is two zeros, + or - moves from here. The hour counts: most timelines begin at 01:00:00:00, so second 10 is 01001000.
- Careful: with a clip selected the typed time moves the clip. First click an empty place of the timeline.
- Cut: razor button (b), click in the clip, then arrow (a). Or cmd+b at the playhead.
- Trim: drag a clip edge. shift+[ and shift+] trim start or end to the playhead.
- Remove: click the clip, `delete` leaves a hole; the forward delete key closes it.
- shift+z shows the whole timeline, cmd+z undoes.
- Search effects, titles, transitions: shift+space, type, click the hit.
- Export: File > Quick Export, or the Deliver page.
- Careful: Live Save stores changes at once. Before a test: click the timeline in the Media Pool, Edit > Duplicate Timeline.

## titles
- Effects Library (button at the upper left) > Toolbox > Titles. Drag Text or Text+ onto a track above the picture, to the place where it should begin; drag its right edge for the length.
- Click the title in the timeline, open Inspector (upper right), type the words into the text box there. Font, size, colour and Position are below it.
- Exact length: click it, cmd+d, type seconds and frames, for example 300 for three seconds.
- Fade a title: point at it, drag the small white handles at its upper corners inwards.
- Drop-in designs (lower thirds and so on) are in the same list.

## transitions
- Click the cut between two clips, then right-click it and choose a Cross Dissolve length. Or cmd+t for the standard one (one second).
- Others: Effects Library > Toolbox > Video Transitions, drag one onto the cut.
- Length: drag an end of the transition in the timeline, or click it and type Duration in the Inspector.
- shift+t adds only a sound crossfade, option+t only the picture.
- Fade from black: transition on the outer edge of the first or last clip, or the white handles in the upper corners of the clip.
- Careful: it needs spare picture beyond the cut. If it does not appear or is short, trim both clips a little first.

## audio
- Volume: drag the thin line across the sound clip up or down (shift for fine steps). Exact: click the clip, Inspector > Audio > Volume, type the dB.
- Volume that changes: option+click on the line sets points, drag them.
- Fades: point at the sound clip, drag the white handles at the upper corners inwards.
- Sound and picture move together while Linked Selection (chain button) is on.
- Track M is mute, S is solo.

## speed
- Right-click the clip > Change Clip Speed. Type Speed in percent, or a Duration. Tick Ripple Sequence so that later clips move along, Pitch Correction for a natural voice, Reverse to play it backwards. Change.
- Same in the Inspector under Speed Change.

## export
- Quick: File > Quick Export, choose a preset such as H.264, Export, then name and folder in the file window, Save. Presets named after a service upload the film: only on a clear request.
- Only a part: set the playhead, i for the start and o for the end first.
- Exact: Deliver page. Render Settings at the upper left: Custom Export, File Name at the top, Browse for the Location, Single Clip, Format and Codec under Video. The File tab has Filename Uses for the name.
- Add to Render Queue, then Render All at the upper right. Adding alone writes nothing.
- "Render may overwrite existing clips": give another name.
- When the user asks for a script: Workspace > Console, or Workspace > Scripts.
