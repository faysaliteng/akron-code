---
id: android-studio
name: Android Studio
mac: Android Studio
win: studio64.exe
sites:
about: programs for Android
checked: current docs, 2026-12-25
sources: https://developer.android.com/studio/intro/keyboard-shortcuts, https://developer.android.com/studio/run, https://developer.android.com/studio/run/managing-avds
---
- Run: in the toolbar at the top choose the program, then the device in the menu beside it, then the green play button ([mac] ctrl+r, [win] shift+f10).
- Find anything (file, setting, command): press shift twice, type, return. Commands only: cmd+shift+a / ctrl+shift+a.
- A file by name: [mac] cmd+shift+o, [win] ctrl+shift+n. Or click it in the Project window at the left (cmd+1 / alt+1).
- Go to a line: cmd+l / ctrl+g, type the number.
- Find in the file: cmd+f / ctrl+f. In the project: cmd+shift+f / ctrl+shift+f.
- Tidy the code: Code > Reformat Code (opt+cmd+l / ctrl+alt+l).
- Fix offered: click the light bulb (opt+return / alt+enter), for example to add a missing import.
- Build without running: the hammer button (cmd+f9 / ctrl+f9). Errors are in the Build window at the bottom; click one to go to its line.
- Messages of the running program: Logcat (cmd+6 / alt+6), with a filter field at its top.
- Devices: View > Tool Windows > Device Manager; the play button starts one.
- Files save by themselves.
- Careful: until the Gradle sync at the bottom is done, running and finding do not work right. Wait for it. After a change in a Gradle file click Sync Now.
- Careful: ctrl+r is run on the Mac but replace on Windows.
- Careful: while suggestions are open, return and tab take one. escape closes them first.
- Careful: an emulator needs a minute to start. Do not press Run again.
- Careful: loading SDK parts takes gigabytes and shows a licence. Ask the user.

## edit
- Change a name everywhere: right-click it > Refactor > Rename (shift+f6), type, return. Look at the preview when one is shown.
- Definition: cmd-click or ctrl+click the name (cmd+b / ctrl+b).
- Comment lines on or off: cmd+/ or ctrl+/.
- Unused imports away: [mac] ctrl+opt+o, [win] ctrl+alt+o.
- Recent files: cmd+e / ctrl+e.
- Only the text on the screen: cmd+shift+f12 / ctrl+shift+f12; the same again brings the windows back. escape goes from a window back to the text.
- Small change while the program runs: Apply Changes beside the play button; bigger ones need a new run.
- Layout files: Code, Split and Design at the top right switch between text and picture.
- Settings: [mac] cmd+, and [win] ctrl+alt+s.
