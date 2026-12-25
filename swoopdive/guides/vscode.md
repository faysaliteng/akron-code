---
id: vscode
name: Visual Studio Code
mac: Visual Studio Code; Code
win: Code.exe
linux: Visual Studio Code; code
sites: vscode.dev
about: code editor
checked: December 2026 docs, 2026-12-25
sources: https://code.visualstudio.com/docs/reference/default-keybindings, https://code.visualstudio.com/docs/editing/getting-started/userinterface, https://code.visualstudio.com/docs/editing/workspaces/workspace-trust
---
- Open a folder: File > Open Folder. The files are then in the Explorer at the left (cmd+shift+e / ctrl+shift+e); one click shows a file, a double-click keeps its tab.
- A file by name: cmd+p / ctrl+p, type part of the name, return. Add `:120` to land on that line.
- Any command: cmd+shift+p / ctrl+shift+p, type two words of its name, return. Quicker than searching menus.
- Go to a line: click the line number in the bar at the bottom (ctrl+g), type it, return.
- Find in the file: cmd+f / ctrl+f. In all files: the magnifier at the left (cmd+shift+f / ctrl+shift+f); click a hit to go there.
- New file: the New File button at the top of the Explorer, type the name with its ending, return.
- Tidy the code: right-click in the text > Format Document ([mac] opt+shift+f, [win] shift+alt+f, [linux] ctrl+shift+i).
- Save: cmd+s / ctrl+s. A dot on the tab means not saved.
- Run: the play button at the top right, or Run > Run Without Debugging (ctrl+f5). With debugging: f5.
- Terminal and problems: Terminal > New Terminal; the panel under the text has a tab for each (ctrl+` and cmd+shift+m / ctrl+shift+m).
- Careful: typed brackets and quotes are closed by themselves and lines are indented. Paste longer code instead of typing it.
- Careful: while a list of suggestions is open, return and tab take the suggestion. escape closes it first.
- Careful: a new folder brings a question about trust. Until it is trusted, running and extensions are off. Trust is the user's choice.
- Careful: keys go where the focus is: click into the text before typing, not into the terminal or chat.

## edit
- Change a name everywhere: click it, right-click > Rename Symbol (f2), type, return.
- Same word several times: cmd+d / ctrl+d marks the next one too; type once for all.
- Fix offered: click the light bulb (cmd+. / ctrl+.).
- Comment lines on or off: cmd+/ or ctrl+/. Move a line: opt+up / alt+up.
- Replace in the file: [mac] opt+cmd+f, [win] ctrl+h. In all files: cmd+shift+h / ctrl+shift+h; read the hits before Replace All.
- Definition of a name: right-click > Go to Definition (f12). A symbol in the file: cmd+shift+o / ctrl+shift+o.
- Two files side by side: drag a tab to the right edge, or the split button at the top right.
- Long lines: opt+z / alt+z wraps them.

## window
- Views are the icons at the far left: Explorer, Search, Source Control, Run, Extensions. A click on the open one hides the side bar (cmd+b / ctrl+b).
- Settings: the gear at the bottom left > Settings (cmd+, / ctrl+,); type a word in its search field. It may open as a box over the text; escape or a click outside closes it.
- All shortcuts: cmd+k cmd+s / ctrl+k ctrl+s.
- Files changed: Source Control shows them; a click shows old and new side by side.
- Closed tab back: cmd+shift+t / ctrl+shift+t. Save all: File > Save All.
- Show a file on the disk: right-click it > Reveal in Finder, or Reveal in File Explorer.
- Copy the path: right-click the file > Copy Path.
