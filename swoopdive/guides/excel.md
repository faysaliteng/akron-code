---
id: excel
name: Microsoft Excel
mac: Microsoft Excel
win: excel.exe
sites:
about: spreadsheets, tables, formulas, charts
checked: Microsoft 365, 2026-12-25
sources: https://support.microsoft.com/en-us/office/keyboard-shortcuts-in-excel-1798d9d5-842a-42b8-9c99-9b7213f0040f, https://support.microsoft.com/en-us/excel/select-specific-cells-or-ranges-in-excel, https://support.microsoft.com/en-us/office/enter-data-manually-in-worksheet-cells-c798181d-d75a-41b1-92ad-6c0800f80038, https://support.microsoft.com/en-us/office/sort-data-in-a-range-or-table-62d0b95d-2a90-4610-a6ae-2e545c4a4654, https://support.microsoft.com/en-us/office/filter-data-in-a-range-or-table-01832226-31b5-4568-8806-38c37dcc180e, https://support.microsoft.com/en-us/excel/overview-of-excel-tables, https://support.microsoft.com/en-us/excel/get-started/create-a-pivottable-to-analyze-worksheet-data, https://support.microsoft.com/en-us/excel/find-and-remove-duplicates, https://support.microsoft.com/en-us/excel/change-the-column-width-and-row-height, https://support.microsoft.com/en-us/excel/rename-a-worksheet, https://support.microsoft.com/en-us/excel/get-started/create-a-chart-from-start-to-finish, https://support.microsoft.com/en-us/excel/move-or-resize-a-chart, https://support.microsoft.com/en-us/excel/get-started/freeze-panes-to-lock-rows-and-columns, https://support.microsoft.com/en-us/excel/save-a-workbook-to-text-format-txt-or-csv, https://support.microsoft.com/en-us/office/save-a-file-in-office-for-mac-421a5172-9bc6-4ef0-b452-c0939bdce786, https://support.microsoft.com/en-us/office/stop-automatically-changing-numbers-to-dates-452bd2db-cc96-47d1-81e4-72cec11c4ed8, https://support.microsoft.com/en-us/excel/keeping-leading-zeros-and-large-numbers, https://support.microsoft.com/en-us/office/turn-automatic-completion-of-cell-entries-on-or-off-0f4aa749-b927-4ea7-adaa-86f8d4f9fe20, https://support.microsoft.com/en-us/office/change-the-character-used-to-separate-thousands-or-decimals-c093b545-71cb-4903-b205-aebb9837bd1e
---
- Jump or select: click the Name Box left of the formula bar, type `B3` or `A1:D20`, `return`.
- Block of values: click the first cell, `tab` between cells, `return` at the end of the row: it goes to the first column of the next row.
- Fill down: drag the small square at the lower right corner of the cell; a double-click fills down beside the data.
- Table: click in the data, Home > Format as Table, pick a style, tick "My table has headers" (ctrl+t, macOS cmd+t).
- Sort: click one cell of the column, Data > Sort A to Z or Z to A. Filter: Data > Filter, then the arrow in the header.
- Number format: list on the Home tab, or ctrl+1 (macOS cmd+1).
- Column width: double-click the line right of the column letter. `#####` only means too narrow.
- Freeze: click the cell below and right of what stays (B2 = first row and column), View > Freeze Panes > Freeze Panes.
- Sheets: double-click a tab to rename, shift+f11 adds one.
- [win] alt+q searches commands by name.
- [win] f12 is Save As: type the whole path in File name.
- [mac] cmd+shift+s is Save As: name first, then cmd+shift+g for the folder path.
- Menu names here are the English ones; other languages use their own.
- Careful: `12/2` becomes a date and `007` becomes 7. Type `'` first, or set the cells to Text first.
- Careful: Excel completes text from the same column, `tab` and `return` accept it. `backspace` removes the added part.
- Careful: while a cell is edited most buttons are grey: `return` or `escape` first.
- Careful: where the decimal sign is a comma, type `1,5` and put `;` between the arguments of a function.

## data
- Sort by several columns: Data > Sort, one level per column, header box ticked. Blank cells always go last; numbers stored as text sort apart from real numbers.
- Filter by a value: arrow in the header, untick, OK. By a condition: arrow > Number Filters or Text Filters, choose the comparison, type the value, OK. Clear Filter is in the same menu.
- A filtered column shows a funnel in its header: rows are hidden, not gone.
- Mark duplicates: Home > Conditional Formatting > Highlight Cells Rules > Duplicate Values.
- Remove duplicates: Data > Remove Duplicates, tick the columns that count, OK. The rows are deleted: copy the sheet first.
- PivotTable: click in the data (one header row, no empty rows or columns), Insert > PivotTable > New Worksheet > OK. In the field pane tick a field or drag it to Rows, Columns or Values.
- In a table a formula typed into one cell fills the whole column. Table Design > Total Row adds the sums.
- Insert rows: right-click the row number > Insert. Several selected rows insert as many.
- Paste values only: right-click > Paste Special > Values.

## charts
- Drag over the data with its headers, Insert > Recommended Charts, look through the previews, All Charts for every type, OK.
- [win] alt+f1 puts a standard chart beside the data at once, f11 on a sheet of its own.
- The chart often covers the data: drag it by its empty area to free cells, drag a corner handle for the size.
- Title: click it, type the new text. Axis titles, labels, legend: Chart Design > Add Chart Element.
- Other type or data: Chart Design > Change Chart Type, Select Data.
- Chart Design > Move Chart puts it on another sheet.
- The Chart Design tab only shows while the chart is selected.
- [mac] A PivotChart needs a PivotTable first.

## formulas
- Type `=`, then click cells or drag over ranges instead of typing them, `return`. `escape` throws the entry away.
- `$` for a fixed cell: f4 while the pointer is in the reference (macOS cmd+t).
- Sum: click below the numbers, Home > AutoSum, check the frame around the range, `return`.
- fx left of the formula bar opens the function search with a field for each argument. Use it when the program is not in English: the functions have other names there.
- One entry for many cells: select them, type, ctrl+return (macOS cmd+return).
- New line inside a cell: alt+return (macOS option+return).
- Formulas instead of results: Formulas > Show Formulas, the same again to go back.
- Look at the formula bar, not at the cell, to see what is really in it.
- Dates and long numbers: more than 15 digits are cut to zeros, so enter card or order numbers as Text.

## files
- CSV: Save As, choose CSV in the list of file types. Only the visible sheet is saved, formats and formulas are lost, a message warns. Save the workbook as xlsx first.
- [win] PDF: File > Export > Create PDF/XPS, or Save As with type PDF.
- [mac] PDF: Save As, File Format > PDF. No folders of this Mac in the window: click On My Mac.
- [win] File > Options > Advanced holds "Enable AutoComplete for cell values" and "Use system separators". Change them only if the user agrees.
- Several tabs highlighted means every entry goes into all of them: click another tab first.
- A message about a protected sheet: stop and ask the user.
- Yellow bar "Protected View": the file is read only. Enable Editing only for files the user trusts.
- When the user asks for a macro: alt+f11 (macOS option+f11) opens the editor; the file must be saved as xlsm.
