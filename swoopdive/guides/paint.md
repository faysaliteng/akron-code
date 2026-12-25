---
id: paint
name: Microsoft Paint
mac:
win: mspaint.exe
sites:
about: simple picture editing on Windows 11
checked: 11.2609, 2026-12-25
sources: https://www.microsoft.com/en-za/windows/paint, https://learn.microsoft.com/en-us/windows-insider/release-notes/apps/paint, https://blogs.windows.com/windows-insider/2023/09/07/background-removal-in-paint-begins-rolling-out-to-windows-insiders/, https://blogs.windows.com/windows-insider/2023/09/18/paint-app-update-adding-support-for-layers-and-transparency-begins-rolling-out-to-windows-insiders/, https://blogs.windows.com/windows-insider/2025/09/17/paint-snipping-tool-and-notepad-app-updates-begin-rolling-out-to-windows-insiders/, https://www.windowscentral.com/software-apps/windows-11/3-easy-ways-to-crop-images-on-windows-11-no-extra-tool-needed, https://tutorialtactic.com/blog/paint-shortcut-keys/, https://pureinfotech.com/use-image-layers-paint-windows-11/
---
- Open: File > Open (ctrl+o), type the path.
- Exact size: Resize button in the Image group of the toolbar (ctrl+w). Choose Pixels, keep Maintain aspect ratio on, type one number, OK.
- Only the area, not the picture: File > Image properties (ctrl+e), Width and Height.
- Crop: Select tool (rectangle), drag a box, Crop button in the Image group.
- Remove background: Remove background button in the Image group. With a box drawn by the Select tool it works only inside the box.
- Text: Text tool (A), click or drag a box, choose font and size in the bar that appears, type, click outside to end.
- Second picture on top: File > Import to canvas > From a file, or paste it (ctrl+v). Drag it to its place while the dotted frame is there.
- Other format or name: File > Save as (f12), choose PNG, JPEG, BMP or GIF, type folder and name.
- Zoom: ctrl+page_up and ctrl+page_down.
- Careful: ctrl+s replaces the opened file at once. Save as first when the original must stay.
- Careful: text cannot be changed after the click outside. Then ctrl+z and type it again.
- Careful: a pasted or marked part sticks to the picture as soon as you click elsewhere. Finish size and place first; `escape` ends a selection.
- Careful: transparency stays only in PNG, not in JPEG.
- Careful: dragging the small squares at the edge of the canvas can cut or stretch the picture. Use the Resize window.

## layers
- Layers button at the right of the toolbar opens the panel at the side. Plus adds a layer (ctrl+shift+n); click a layer before drawing on it; drag to change the order; right-click for Merge down and delete.
- Hide the white ground: the eye at the background in that panel (ctrl+shift+h).
- PNG and JPEG join all layers. To go on later: File > Save as project, which writes a .paint file (newer versions only).
- Copy what is visible from all layers: ctrl+shift+c. ctrl+c takes the active layer only.
- Exact steps: arrow keys move a selection by one pixel, ctrl+drag copies it.
