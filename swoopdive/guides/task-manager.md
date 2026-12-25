---
id: task-manager
name: Task Manager
mac:
win: Taskmgr.exe
sites:
about: running programs and load on Windows
checked: Windows 11, 2026-12-25
sources: https://learn.microsoft.com/en-us/troubleshoot/windows-server/support-tools/support-tools-task-manager, https://support.microsoft.com/en-us/windows/configure-startup-applications-in-windows-115a420a-0bff-4a6f-90e0-1934c844e473, https://blogs.windows.com/windows-insider/2022/11/28/announcing-windows-11-insider-preview-build-25247/
---
- Open it with ctrl+shift+escape, or right-click the Start button > Task Manager.
- Find a program: click the search box at the top (alt+f), type its name, its publisher or its process number. The filter stays when you change the page; clear it afterwards.
- Pages are on the left: Processes, Performance, Startup apps, Users, Details, Services.
- What uses the most: on Processes click the heading CPU, Memory or Disk; the biggest is then on top.
- A program that hangs: click it, then End task at the top, or right-click it for the same.
- Programs at startup: Startup apps, click one, then Enable or Disable. The same list is in Settings > Apps > Startup.
- More columns: on Details right-click a heading > Select columns.
- Exact load for each processor: Performance, right-click the graph > Change graph to > Logical processors.
- If only a short list is shown, click More details at the bottom.
- Careful: End task closes without saving. Try the program's own close button first, and ask the user when work may be open.
- Careful: do not end Windows processes or services that you do not know; the system may stop.
- Careful: rows jump while the list is sorted by load. Click the row and check that the right name is marked before pressing End task, or sort by name.
- Careful: menu names differ in other languages; go by their place and sign.
