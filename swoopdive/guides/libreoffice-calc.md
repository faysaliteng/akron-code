---
id: libreoffice-calc
name: LibreOffice Calc
mac: LibreOffice
win: scalc.exe; soffice.bin
linux: LibreOffice Calc; LibreOffice; soffice.bin
sites:
about: spreadsheets, tables, formulas, charts
checked: 26.2, 2026-12-25
sources: https://help.libreoffice.org/latest/en-US/text/shared/01/search_commands.html, https://help.libreoffice.org/latest/en-US/text/shared/01/ref_pdf_export.html, https://help.libreoffice.org/latest/en-US/text/shared/04/01010000.html, https://help.libreoffice.org/latest/en-US/text/scalc/04/01020000.html, https://help.libreoffice.org/latest/en-US/text/scalc/main0206.html, https://help.libreoffice.org/latest/en-US/text/scalc/02/06010000.html, https://help.libreoffice.org/latest/en-US/text/scalc/guide/calc_series.html, https://help.libreoffice.org/latest/en-US/text/scalc/guide/autofilter.html, https://help.libreoffice.org/latest/en-US/text/scalc/guide/line_fix.html, https://help.libreoffice.org/latest/en-US/text/scalc/guide/auto_off.html, https://help.libreoffice.org/latest/en-US/text/scalc/guide/format_value.html, https://help.libreoffice.org/latest/en-US/text/scalc/guide/text_numbers.html, https://help.libreoffice.org/latest/en-US/text/scalc/guide/csv_files.html, https://help.libreoffice.org/latest/en-US/text/scalc/guide/rename_table.html, https://help.libreoffice.org/latest/en-US/text/scalc/01/12030100.html, https://help.libreoffice.org/latest/en-US/text/shared/guide/chart_insert.html, https://help.libreoffice.org/latest/en-US/text/shared/optionen/01060900.html, https://help.libreoffice.org/latest/en-US/text/shared/optionen/01140000.html, https://books.libreoffice.org/en/CG252/CG25201-Introduction.html
---
- Jump: click the Name Box left of the formula bar, type `B3`, `return`.
- Values: click the first cell, `tab` goes right, `return` goes down. After the first row look where the cursor stands.
- Fill down: drag the small square at the lower right corner of the cell; numbers count up, with ctrl (macOS cmd) they are copied. A double-click fills beside the data.
- Sort: select the data, Data > Sort, choose column and direction; tick that the range contains column labels.
- Filter: click in the data, Data > AutoFilter, then the arrow in the header.
- Number format: Format > Cells > Numbers (ctrl+1, macOS cmd+1).
- Freeze: click the cell below and right of what stays, View > Freeze Rows and Columns.
- Chart: select the data, Insert > Chart, Finish at once or go through the steps.
- Double-click a sheet tab to rename it.
- Find a command: Help > Search Commands, type its name.
- Save: File > Save As. For xlsx or csv choose the type; a question about the format follows: keep the one the user asked for.
- PDF: File > Export As > Export as PDF > Export, then the file name.
- Menu names here are the English ones; other languages use their own.
- Careful: after copying, `return` pastes once more. Press `escape` first.
- Careful: `backspace` on a cell opens a window, `delete` empties it.
- Careful: `1.1` or `3/4` may turn into a date. Type `'` first, or set the cells to Text before typing.
- Careful: text is completed from the column while typing. Tools > AutoInput switches that off.

## more
- New line in a cell: ctrl+return (macOS cmd+return). alt+return (macOS option+return) fills all selected cells with the entry. This differs from Excel.
- Decimal sign follows the locale of the program. The sign between function arguments stands under Tools > Options > LibreOffice Calc > Formula (macOS LibreOffice > Preferences).
- Functions can have translated names: click fx beside the formula bar and choose there.
- f2 edits a cell, f4 toggles `$` in a reference.
- Column width: double-click the line right of the column letter.
- Paste values only: ctrl+shift+v (macOS cmd+shift+v) opens Paste Special.
- Series with a step: select, Sheet > Fill Cells > Fill Series.
- CSV: only the visible sheet is saved. Tick "Edit filter settings" to choose the separator.
- Opening a CSV shows a window with a preview: check separator and character set before OK.
