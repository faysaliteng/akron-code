---
id: xcode
name: Xcode
mac: Xcode
win:
sites:
about: programs for Apple devices
checked: Xcode for macOS 27, 2026-12-25
sources: https://developer.apple.com/documentation/xcode/configuring-the-xcode-project-window, https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices, https://developer.apple.com/documentation/xcode/finding-and-replacing-content-in-a-project, https://developer.apple.com/documentation/xcode/editing-source-files-in-xcode, https://useyourloaf.com/blog/xcode-keyboard-shortcuts, https://spin.atomicobject.com/xcode-keyboard-shortcuts/
---
- Run: choose the scheme and beside it the device in the toolbar at the top, then click the play button (cmd+r). The square button stops it (cmd+.).
- Only build: Product > Build (cmd+b). Tests: Product > Test (cmd+u).
- What went wrong: click the red sign in the middle of the toolbar; the Issue navigator opens at the left. Click an error to go to its line.
- A file by name: File > Open Quickly (cmd+shift+o), type part of the name, return. Or click it in the Project navigator (folder icon at the left, cmd+1).
- Find in the file: cmd+f. In the project: the magnifier above the left column, type, return, click a hit.
- Go to a line: cmd+l, type the number, return.
- Indent again: mark the lines, ctrl+i. Comment on or off: cmd+/.
- Program output: the debug area at the bottom, shown with cmd+shift+y.
- Files save by themselves before a run; cmd+s saves now.
- Careful: while suggestions are open, return takes the marked one and tab takes the grey text. escape closes them first.
- Careful: a wrong device is the most frequent reason for a failed run. Look at the toolbar first. My Mac is for Mac programs.
- Careful: a Get button beside a device means that several gigabytes are still missing. Ask the user before loading them.
- Careful: errors about signing need the user's team or account. Do not change them on your own.
- Careful: the first build and "Indexing" take minutes; old errors can stay until the next build.
- Careful: Replace All in the Find navigator changes the whole project.

## window
- Left column: navigators, chosen by the small icons at its top. The button at the far left of the toolbar hides or shows it.
- Right column: inspectors for the marked file or object, button at the far right of the toolbar.
- Second editor: the + button at the right above the text > Editor Pane on Right. The x at its left closes it.
- Tabs: View > Show Editor Tab Bar.
- Editor options, minimap, canvas: the menu button at the right above the text.
- Preview of a screen: the canvas beside the text (opt+cmd+return); opt+cmd+p starts it again.
- Clean before a new build: Product > Clean Build Folder (cmd+shift+k).
- Placeholders in new code: tab goes to the next, shift+tab back.
- Simulated devices run in the window of Device Hub; click there to use the program.
- Settings: Xcode > Settings (cmd+,).
