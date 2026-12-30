export const VBA_SNIPPET = `Option Explicit

Sub MergeWorkbooksInFolder()
    Const HEADER_ROWS As Long = 1
    Const ADD_SOURCE_COLUMN As Boolean = False

    Dim folderPicker As FileDialog
    Dim targetBook As Workbook
    Dim targetSheet As Worksheet
    Dim sourceBook As Workbook
    Dim sourceSheet As Worksheet
    Dim folderPath As String
    Dim fileName As String
    Dim nextRow As Long
    Dim sourceRow As Long
    Dim lastSourceRow As Long
    Dim dataStartRow As Long
    Dim dataColumn As Long
    Dim extraColumns As Long

    Set folderPicker = Application.FileDialog(msoFileDialogFolderPicker)
    folderPicker.Title = "Select the folder with Excel workbooks"
    If folderPicker.Show <> -1 Then Exit Sub
    folderPath = folderPicker.SelectedItems(1)

    Application.ScreenUpdating = False
    Application.DisplayAlerts = False
    Set targetBook = Workbooks.Add(xlWBATWorksheet)
    Set targetSheet = targetBook.Worksheets(1)
    targetSheet.Name = "Merged"

    extraColumns = IIf(ADD_SOURCE_COLUMN, 2, 0)
    nextRow = 1
    fileName = Dir(folderPath & Application.PathSeparator & "*.xls*")

    Do While Len(fileName) > 0
        If Not fileName Like "~$*" And LCase$(fileName) <> LCase$(targetBook.Name) Then
            Set sourceBook = Workbooks.Open(FileName:=folderPath & Application.PathSeparator & fileName, ReadOnly:=True, UpdateLinks:=0)
            For Each sourceSheet In sourceBook.Worksheets
                lastSourceRow = sourceSheet.Cells(sourceSheet.Rows.Count, 1).End(xlUp).Row
                dataColumn = sourceSheet.Cells(1, sourceSheet.Columns.Count).End(xlToLeft).Column
                If lastSourceRow >= HEADER_ROWS + 1 And dataColumn >= 1 Then
                    If nextRow = 1 Then
                        sourceSheet.Range(sourceSheet.Cells(HEADER_ROWS, 1), sourceSheet.Cells(HEADER_ROWS, dataColumn)).Copy Destination:=targetSheet.Cells(1, extraColumns + 1)
                        If ADD_SOURCE_COLUMN Then
                            targetSheet.Cells(1, 1).Value = "Source_File"
                            targetSheet.Cells(1, 2).Value = "Source_Sheet"
                        End If
                        nextRow = 2
                    End If
                    dataStartRow = HEADER_ROWS + 1
                    For sourceRow = dataStartRow To lastSourceRow
                        sourceSheet.Range(sourceSheet.Cells(sourceRow, 1), sourceSheet.Cells(sourceRow, dataColumn)).Copy Destination:=targetSheet.Cells(nextRow, extraColumns + 1)
                        If ADD_SOURCE_COLUMN Then
                            targetSheet.Cells(nextRow, 1).Value = fileName
                            targetSheet.Cells(nextRow, 2).Value = sourceSheet.Name
                        End If
                        nextRow = nextRow + 1
                    Next sourceRow
                End If
            Next sourceSheet
            sourceBook.Close SaveChanges:=False
        End If
        fileName = Dir()
    Loop

    targetSheet.Columns.AutoFit
    Application.DisplayAlerts = True
    Application.ScreenUpdating = True
    MsgBox "Merged rows: " & (nextRow - 2), vbInformation
End Sub
`;
