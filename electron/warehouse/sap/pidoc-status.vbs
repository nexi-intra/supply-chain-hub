' CountPoint - a PI document's status in SAP. READ ONLY.
' Usage: pidoc-status.vbs <outDir> <outFile> <docNo> <year> <counts|->
' Opens its OWN session on the connection to the system CountPoint is set to (COUNTPOINT_SAP_SYSTEM) in the client it
' expects (COUNTPOINT_SAP_CLIENT); never another system or client. MI03 (display): the items (F5, the overview: item,
' material, stock type, deletion flag) and the header (count status ZSTAT, adjustment status DSTAT, "Delete" status
' LSTAT, reference XBLNI, plant, storage location). SAP keeps no print status. Only with "counts", for a counted document
' that is neither posted nor deleted, MI05 shows each item's quantity and, with "Change Serial Numbers Entered", its
' serial numbers: MI05 holds the document while it is open, so it is not waited for when another session holds it, and
' it is left after COUNTS_SECONDS. Each dialog is read page by page and left with Continue, nothing is changed, and the
' session is closed without Save (from the connection when a popup keeps /i out). Nobody waits for the user.
' <outFile> (UTF-8) gets one line per item: item<TAB>material<TAB>stock type<TAB>deleted (X)<TAB>counted<TAB>zero count
' (X)<TAB>number of serial numbers<TAB>serial numbers (comma-separated); fields MI05 did not read are empty.
' Output: {"ok":true,"exists":true,"zstat":"X","dstat":"","lstat":"","reference":"CP..","plant":"D301","sloc":"D000",
' "items":"saved","counts":"read|skipped|locked|no-access|timeout|failed","countsMessage":".."}; for a document SAP does
' not have {"ok":true,"exists":false,"message":"E: .."}; else {"ok":false,"error":".."}.
Option Explicit
On Error Resume Next

Const SUB_AREA_MI05 = "wnd[0]/usr/sub:SAPMM07I:0731/"
Const COUNTS_SECONDS = 240
Dim systemName, client, outDir, outFile, docNo, year, wantCounts
Dim app, conn, base, s, before, beforeIds, ownId, fso, items, firstScreen, screenNo, said
Dim exists, zstat, dstat, lstat, reference, plant, sloc, itemsState, countsState, countsMessage

' One item of the document as SAP shows it; what MI05 does not read stays empty.
Class ItemInfo
  Public material, stockType, deleted, counted, zero, serialCount, serials
  Private Sub Class_Initialize()
    material = ""
    stockType = ""
    deleted = ""
    counted = ""
    zero = ""
    serialCount = ""
    serials = ""
  End Sub
End Class


Function JsonText(value)
  Dim t
  t = CStr(value)
  t = Replace(t, "\", "\\")
  t = Replace(t, """", "\""")
  t = Replace(t, vbCr, " ")
  t = Replace(t, vbLf, " ")
  JsonText = """" & t & """"
End Function

Sub Finish(ok, message)
  On Error Resume Next
  CloseOwnSession
  If Not ok Then
    WScript.StdOut.WriteLine "{""ok"":false,""error"":" & JsonText(message) & "}"
  ElseIf Not exists Then
    WScript.StdOut.WriteLine "{""ok"":true,""exists"":false,""message"":" & JsonText(message) & ",""items"":""none"",""counts"":""skipped"",""countsMessage"":""""}"
  Else
    WScript.StdOut.WriteLine "{""ok"":true,""exists"":true,""zstat"":" & JsonText(zstat) & ",""dstat"":" & JsonText(dstat) & ",""lstat"":" & JsonText(lstat) & _
      ",""reference"":" & JsonText(reference) & ",""plant"":" & JsonText(plant) & ",""sloc"":" & JsonText(sloc) & ",""items"":" & JsonText(itemsState) & _
      ",""counts"":" & JsonText(countsState) & ",""countsMessage"":" & JsonText(countsMessage) & "}"
  End If
  WScript.Quit 0
End Sub

Sub WaitIdle()
  Dim n
  For n = 1 To 3000
    If s Is Nothing Then Exit Sub
    If Not s.Busy Then Exit Sub
    WScript.Sleep 100
  Next
End Sub

' Whether CountPoint's own session (ownId) is still open. Other SAP jobs open and close sessions on the same connection
' meanwhile, so the list can change while it is read: a pass that fails or sees the count change is repeated (three
' times at most), and "closed" needs a clean pass without ownId, confirmed by a second one 300 ms later.
Function SessionOpen()
  On Error Resume Next
  Dim attempt, total, after, k, id, found, misses
  SessionOpen = True
  misses = 0
  For attempt = 1 To 4
    Err.Clear
    found = False
    total = -1
    after = -2
    total = conn.Children.Count
    For k = 0 To total - 1
      id = ""
      id = CStr(conn.Children(CInt(k)).Id)
      If id = ownId Then found = True
    Next
    after = conn.Children.Count
    If Err.Number <> 0 Or after <> total Then
      Err.Clear
      WScript.Sleep 100
    ElseIf found Then
      Exit Function
    Else
      misses = misses + 1
      If misses = 2 Then SessionOpen = False : Exit Function
      WScript.Sleep 300
    End If
  Next
  SessionOpen = (misses = 0)
  Err.Clear
End Function

Sub CloseOwnSession()
  On Error Resume Next
  Dim n
  If s Is Nothing Then Exit Sub
  If Not SessionOpen() Then Set s = Nothing : Exit Sub
  ' F12 cancels popups; nothing is saved. A few tries only: SAP answers F12 on the serial number dialog with a
  ' confirmation that does not take F12.
  For n = 1 To 5
    Err.Clear
    If s.Children.Count < 2 Then Exit For
    s.findById("wnd[" & (s.Children.Count - 1) & "]").sendVKey 12
    WaitIdle
  Next
  Err.Clear
  ' Closing the session discards anything unsaved and leaves the document unlocked.
  s.findById("wnd[0]/tbar[0]/okcd").Text = "/i"
  s.findById("wnd[0]").sendVKey 0
  For n = 1 To 50
    WScript.Sleep 100
    If Not SessionOpen() Then Exit For
  Next
  ' A popup left open keeps /i from the session: the connection closes it instead, which discards it just the same.
  If SessionOpen() Then
    Err.Clear
    conn.CloseSession ownId
    For n = 1 To 50
      WScript.Sleep 100
      If Not SessionOpen() Then Exit For
    Next
  End If
  Err.Clear
  Set s = Nothing
End Sub

' The "Maintain Serial Numbers" dialog SAP opens for a serial item in MI04 and MI05 (QS4: SAPLIPW1 0300).
Const SERIAL_TABLE = "wnd[1]/usr/tblSAPLIPW1TC_SERIAL_NUMBERS"

' Scrolls the serial number table to row `top` and fetches it again (SAP redraws it). False when SAP does not show `top`.
Function ScrollSerialTable(ByRef tc, top)
  On Error Resume Next
  Dim at
  ScrollSerialTable = False
  at = -1
  at = tc.VerticalScrollbar.Position
  If Err.Number <> 0 Then Err.Clear : Exit Function
  If at <> top Then
    tc.VerticalScrollbar.Position = top
    WaitIdle
    Set tc = Nothing
    Set tc = s.findById(SERIAL_TABLE)
    at = -1
    at = tc.VerticalScrollbar.Position
    If Err.Number <> 0 Then Err.Clear : Exit Function
  End If
  ScrollSerialTable = (at = top)
End Function

' Every row of the open serial number dialog, read page by page: the cell ids count from the first row shown, and SAP
' ignores a scroll position past the scrollbar's maximum, so the last page overlaps the one before. With `numbers` (an
' array) they are typed into the first rows on the way. Ends at the top again. Empty when the table cannot be read,
' written or scrolled, or has fewer rows than `numbers`.
Function SerialTableValues(numbers)
  On Error Resume Next
  Dim tc, total, shown, last, top, j, cell, rowIndex, writing, values()
  SerialTableValues = Empty
  writing = IsArray(numbers)
  Set tc = Nothing
  Set tc = s.findById(SERIAL_TABLE)
  total = -1
  shown = -1
  last = -1
  total = tc.RowCount
  shown = tc.VisibleRowCount
  last = tc.VerticalScrollbar.Maximum
  If Err.Number <> 0 Then Err.Clear : Exit Function
  If total < 1 Or shown < 1 Or last < 0 Then Exit Function
  If writing Then
    If UBound(numbers) + 1 > total Then Exit Function
  End If
  ReDim values(total - 1)
  top = 0
  Do
    If top > last Then top = last
    If Not ScrollSerialTable(tc, top) Then Exit Function
    For j = 0 To shown - 1
      rowIndex = top + j
      If rowIndex < total Then
        Set cell = Nothing
        Set cell = tc.findById("ctxtRIPW0-SERNR[0," & j & "]")
        If Err.Number <> 0 Then Err.Clear : Exit Function
        If writing Then
          If rowIndex <= UBound(numbers) Then cell.Text = numbers(rowIndex)
        End If
        values(rowIndex) = cell.Text
        If Err.Number <> 0 Then Err.Clear : Exit Function
      End If
    Next
    If top + shown >= total Then Exit Do
    top = top + shown
  Loop
  If Not ScrollSerialTable(tc, 0) Then Exit Function
  SerialTableValues = values
End Function

' The status bar of the main window as "<type>: <text>"; "" when it says nothing.
Function SbarText()
  On Error Resume Next
  Dim kind, text
  SbarText = ""
  kind = ""
  text = ""
  kind = UCase(Trim(CStr(s.findById("wnd[0]/sbar").MessageType)))
  text = Trim(CStr(s.findById("wnd[0]/sbar").Text))
  Err.Clear
  If Len(text) > 0 Then SbarText = kind & ": " & text
End Function

' The title of the top window; "" when it cannot be read.
Function PopupTitle()
  On Error Resume Next
  PopupTitle = ""
  PopupTitle = CStr(s.findById("wnd[" & (s.Children.Count - 1) & "]").Text)
  Err.Clear
End Function

' The text of field <name> (e.g. "IKPF-ZSTAT") anywhere on the main window; Null when the window has no such field.
Function FieldText(name)
  On Error Resume Next
  Dim field, kind
  FieldText = Null
  For Each kind In Array("GuiTextField", "GuiCTextField")
    Set field = Nothing
    Set field = s.findById("wnd[0]/usr").findByName(name, kind)
    If Not field Is Nothing Then FieldText = Trim(CStr(field.Text)) : Exit For
  Next
  Err.Clear
End Function

' The item rows the main window shows now: row number -> fields by name (a checkbox is "X" or ""). The cell ids of a
' step loop end in [row,column].
Sub ReadRows(parent, rows)
  On Error Resume Next
  Dim j, child, name, id, rowNo
  For j = 0 To parent.Children.Count - 1
    Set child = parent.Children(CInt(j))
    If child.ContainerType Then
      ReadRows child, rows
    Else
      name = ""
      name = UCase(CStr(child.Name))
      If name = "RM07I-ZEILI" Or name = "ISEG-MATNR" Or name = "ISEG-BSTAR" Or name = "ISEG-XLOEK" Or name = "ISEG-ERFMG" Or name = "ISEG-XNULL" Then
        id = CStr(child.Id)
        rowNo = -1
        rowNo = CLng(Split(Mid(id, InStrRev(id, "[") + 1), ",")(0))
        If rowNo >= 0 Then
          If Not rows.Exists(rowNo) Then rows.Add rowNo, CreateObject("Scripting.Dictionary")
          If child.Type = "GuiCheckBox" Then
            If child.Selected Then rows.Item(rowNo).Item(name) = "X" Else rows.Item(rowNo).Item(name) = ""
          Else
            rows.Item(rowNo).Item(name) = Trim(CStr(child.Text))
          End If
        End If
      End If
    End If
    Err.Clear
  Next
End Sub

' The item number of a row; "" when the row has none.
Function ItemKey(row)
  On Error Resume Next
  ItemKey = ""
  If row.Exists("RM07I-ZEILI") Then ItemKey = CStr(CLng(row.Item("RM07I-ZEILI")))
  Err.Clear
End Function

' Whether SAP shows a quantity above zero ("12", "1.234"; "0" and "0,000" are zero).
Function HasQuantity(text)
  HasQuantity = Len(Replace(Replace(Replace(Trim(CStr(text)), ".", ""), ",", ""), "0", "")) > 0
End Function

' The serial numbers among the rows of the dialog's table, comma-separated.
Function NonEmpty(values)
  Dim kept, value, serial
  kept = ""
  For Each value In values
    serial = UCase(Trim(CStr(value)))
    If Len(serial) > 0 Then
      If Len(kept) > 0 Then kept = kept & ","
      kept = kept & serial
    End If
  Next
  NonEmpty = kept
End Function

' MI03's items, page by page (Page Down) until every item SAP counts ("Entry x of y") is read.
Function ReadItems()
  On Error Resume Next
  Dim total, pageNo, rows, rowNo, row, key, info, known
  ReadItems = False
  total = -1
  total = CLng(FieldText("RM07I-POSNM"))
  If Err.Number <> 0 Or total < 1 Then Err.Clear : Exit Function
  For pageNo = 1 To 100
    Set rows = CreateObject("Scripting.Dictionary")
    ReadRows s.findById("wnd[0]/usr"), rows
    known = items.Count
    For Each rowNo In rows.Keys
      Set row = rows.Item(rowNo)
      key = ItemKey(row)
      If Len(key) > 0 And Not items.Exists(key) Then
        Set info = New ItemInfo
        If row.Exists("ISEG-MATNR") Then info.material = UCase(row.Item("ISEG-MATNR"))
        If row.Exists("ISEG-BSTAR") Then info.stockType = row.Item("ISEG-BSTAR")
        If row.Exists("ISEG-XLOEK") Then info.deleted = row.Item("ISEG-XLOEK")
        items.Add key, info
      End If
    Next
    If items.Count >= total Then ReadItems = True : Exit Function
    If items.Count = known Then Exit Function
    s.findById("wnd[0]").sendVKey 82
    WaitIdle
  Next
End Function

' The serial numbers of the item on row <rowNo> in MI05: SAP's dialog, read page by page and left with Continue. A
' material without serial numbers gets no dialog; its fields stay empty. When no item of the document has serial numbers
' MI05 has no button for it at all (QS4). False when SAP shows something else.
Function ReadSerials(rowNo, info)
  On Error Resume Next
  Dim windows, code, count, values, state, button
  ReadSerials = False
  Err.Clear
  s.findById(SUB_AREA_MI05 & "txtRM07I-ZEILI[" & rowNo & ",0]").SetFocus
  If Err.Number <> 0 Then Err.Clear : countsMessage = "line-not-found: " & info.material : Exit Function
  Set button = Nothing
  Set button = s.findById("wnd[0]/tbar[1]/btn[25]")
  Err.Clear
  If button Is Nothing Then ReadSerials = True : Exit Function
  button.press
  WaitIdle
  windows = 0
  windows = s.Children.Count
  If Err.Number <> 0 Then Err.Clear : countsMessage = "dialog-unreadable: " & info.material : Exit Function
  If windows = 1 Then
    said = SbarText()
    If InStr(LCase(said), "place the cursor") > 0 Then countsMessage = said : Exit Function
    ReadSerials = True
    Exit Function
  End If
  code = ""
  count = ""
  code = UCase(Trim(CStr(s.findById("wnd[1]/usr/ctxtRIPW0-MATNR").Text)))
  count = Trim(CStr(s.findById("wnd[1]/usr/txtRIPW0-ANZSER").Text))
  If Err.Number <> 0 Or windows <> 2 Or code <> info.material Then Err.Clear : countsMessage = "unexpected-dialog: " & PopupTitle() : Exit Function
  values = SerialTableValues(Empty)
  If Not IsArray(values) Then countsMessage = "serial-table-unreadable: " & info.material : Exit Function
  info.serialCount = count
  info.serials = NonEmpty(values)
  s.findById("wnd[1]").sendVKey 0
  WaitIdle
  state = ""
  state = CStr(s.Info.ScreenNumber) & " " & s.Children.Count
  If Err.Number <> 0 Or state <> "731 1" Then Err.Clear : countsMessage = "dialog-not-closed: " & info.material : Exit Function
  ReadSerials = True
End Function

' MI05 for the document, past SAP's warnings, on the count screen: "" there, else what SAP said ("<type>: <text>"),
' "no-access" or "screen". A document another session holds ("User .. blocks ..") is tried again every 5 s, <tries>
' times in all. MI05 holds the document while it is open.
Function OpenMi05(tries)
  On Error Resume Next
  Dim attempt, n, state, kind, text
  OpenMi05 = "screen"
  For attempt = 1 To tries
    Err.Clear
    s.findById("wnd[0]/tbar[0]/okcd").Text = "/nMI05"
    s.findById("wnd[0]").sendVKey 0
    WaitIdle
    state = ""
    state = CStr(s.Info.Transaction)
    If state <> "MI05" Then Err.Clear : OpenMi05 = "no-access" : Exit Function
    s.findById("wnd[0]/usr/ctxtRM07I-IBLNR").Text = docNo
    s.findById("wnd[0]/usr/txtRM07I-GJAHR").Text = year
    s.findById("wnd[0]").sendVKey 0
    WaitIdle
    ' Warnings (e.g. M7 730: count date differs from the planned date) are confirmed with Enter, as in MI04.
    For n = 1 To 3
      state = ""
      kind = ""
      state = CStr(s.Info.ScreenNumber)
      kind = UCase(Trim(CStr(s.findById("wnd[0]/sbar").MessageType)))
      If state <> "701" Or kind <> "W" Then Exit For
      s.findById("wnd[0]").sendVKey 0
      WaitIdle
    Next
    state = ""
    state = CStr(s.Info.Transaction) & " " & CStr(s.Info.ScreenNumber) & " " & s.Children.Count
    If Err.Number = 0 And state = "MI05 731 1" Then OpenMi05 = "" : Exit Function
    Err.Clear
    kind = ""
    text = ""
    kind = UCase(Trim(CStr(s.findById("wnd[0]/sbar").MessageType)))
    text = Trim(CStr(s.findById("wnd[0]/sbar").Text))
    Err.Clear
    OpenMi05 = "screen"
    If Len(text) > 0 Then OpenMi05 = kind & ": " & text
    If InStr(LCase(text), "block") = 0 Or attempt >= tries Then Exit Function
    WScript.Sleep 5000
  Next
End Function

' Seconds since <start> (a Timer value), also across midnight.
Function SecondsSince(start)
  SecondsSince = Timer - start
  If SecondsSince < 0 Then SecondsSince = SecondsSince + 86400
End Function

' MI05 (nothing is changed or saved): the quantity of each item that is not deleted and the serial numbers of each
' counted one, left after COUNTS_SECONDS (well before the app stops waiting). A document another session holds (e.g.
' MI04 open) is not waited for: "locked" with SAP's message.
Sub ReadCounts()
  On Error Resume Next
  Dim started, pageNo, rows, rowNo, row, key, info, done, known, expected
  countsState = "failed"
  started = Timer
  said = OpenMi05(1)
  If Len(said) > 0 Then
    countsMessage = said
    If said = "no-access" Then countsState = "no-access" : countsMessage = SbarText()
    If InStr(LCase(said), "block") > 0 Then countsState = "locked"
    Exit Sub
  End If
  expected = 0
  For Each key In items.Keys
    If items.Item(key).deleted <> "X" Then expected = expected + 1
  Next
  Set done = CreateObject("Scripting.Dictionary")
  For pageNo = 1 To 100
    Set rows = CreateObject("Scripting.Dictionary")
    ReadRows s.findById("wnd[0]/usr"), rows
    known = done.Count
    For Each rowNo In rows.Keys
      If SecondsSince(started) > COUNTS_SECONDS Then countsState = "timeout" : Exit Sub
      Set row = rows.Item(rowNo)
      key = ItemKey(row)
      If Len(key) > 0 And items.Exists(key) And Not done.Exists(key) Then
        Set info = items.Item(key)
        If row.Exists("ISEG-ERFMG") Then info.counted = row.Item("ISEG-ERFMG")
        If row.Exists("ISEG-XNULL") Then info.zero = row.Item("ISEG-XNULL")
        If HasQuantity(info.counted) Then
          If Not ReadSerials(rowNo, info) Then Exit Sub
        End If
        done.Add key, True
      End If
    Next
    If done.Count >= expected Then countsState = "read" : Exit Sub
    If done.Count = known Then Exit Sub
    s.findById("wnd[0]").sendVKey 82
    WaitIdle
  Next
End Sub

' Writes the items to <outFile> (UTF-8), one per line in item order.
Function SaveItems()
  On Error Resume Next
  Dim keys, i, j, swap, stream, info
  SaveItems = False
  keys = items.Keys
  For i = 0 To UBound(keys) - 1
    For j = i + 1 To UBound(keys)
      If CLng(keys(j)) < CLng(keys(i)) Then swap = keys(i) : keys(i) = keys(j) : keys(j) = swap
    Next
  Next
  Set stream = CreateObject("ADODB.Stream")
  stream.Type = 2
  stream.Charset = "utf-8"
  stream.Open
  For i = 0 To UBound(keys)
    Set info = items.Item(keys(i))
    stream.WriteText keys(i) & vbTab & info.material & vbTab & info.stockType & vbTab & info.deleted & vbTab & info.counted & vbTab & info.zero & vbTab & info.serialCount & vbTab & info.serials & vbCrLf
  Next
  stream.SaveToFile outDir & "\" & outFile, 2
  stream.Close
  SaveItems = (Err.Number = 0)
  Err.Clear
End Function

' A session that is not busy to open a new session from (base), and the sessions open before it (before, beforeIds).
Sub PrepareNewSession()
  On Error Resume Next
  Dim n
  Set base = Nothing
  For n = 0 To conn.Children.Count - 1
    If Not conn.Children(CInt(n)).Busy Then Set base = conn.Children(CInt(n)) : Exit For
  Next
  before = conn.Children.Count
  beforeIds = "|"
  For n = 0 To conn.Children.Count - 1
    beforeIds = beforeIds & conn.Children(CInt(n)).Id & "|"
  Next
  Err.Clear
End Sub

' Opens CountPoint's own session (s, ownId) on conn from a session that is not busy, and checks its system and client.
Sub OpenOwnSession()
  On Error Resume Next
  Dim i
  Set s = Nothing
  PrepareNewSession
  If base Is Nothing Then Finish False, "sap-busy"
  base.CreateSession
  For i = 1 To 300
    If conn.Children.Count > before Then Exit For
    WScript.Sleep 100
  Next
  WScript.Sleep 300
  For i = 0 To conn.Children.Count - 1
    If InStr(beforeIds, "|" & conn.Children(CInt(i)).Id & "|") = 0 Then Set s = conn.Children(CInt(i))
  Next
  If s Is Nothing Then Err.Clear : Finish False, "session-not-created"
  ' The session is tracked (and closed at the end) by its id: one whose id cannot be read is closed right away.
  Err.Clear
  ownId = ""
  ownId = CStr(s.Id)
  If Err.Number <> 0 Or Len(ownId) = 0 Then
    Err.Clear
    s.findById("wnd[0]/tbar[0]/okcd").Text = "/i"
    s.findById("wnd[0]").sendVKey 0
    Set s = Nothing
    Finish False, "session-not-created"
  End If
  WaitIdle
  If s.Info.SystemName <> systemName Or s.Info.Client <> client Then Finish False, "wrong-system"
  Err.Clear
End Sub

' Whether connection c is on <wantedSystem> in <wantedClient>. Its details are read here only: one that cannot be read
' never matches (under On Error Resume Next an error in an If condition would run the Then branch).
Function ConnectionMatches(c, wantedSystem, wantedClient)
  On Error Resume Next
  Dim n, sys, cl
  ConnectionMatches = False
  n = 0
  sys = ""
  cl = ""
  Err.Clear
  n = c.Children.Count
  If Err.Number <> 0 Or n = 0 Then Err.Clear : Exit Function
  sys = CStr(c.Children(0).Info.SystemName)
  cl = CStr(c.Children(0).Info.Client)
  If Err.Number <> 0 Then Err.Clear : Exit Function
  ConnectionMatches = (sys = wantedSystem And cl = wantedClient)
End Function

' The first connection to <wantedSystem> in <wantedClient>; never another system or client.
Function SystemConnection(engine, wantedSystem, wantedClient)
  On Error Resume Next
  Dim n, total, candidate
  Set SystemConnection = Nothing
  total = 0
  total = engine.Children.Count
  For n = 0 To total - 1
    Set candidate = Nothing
    Set candidate = engine.Children(CInt(n))
    If ConnectionMatches(candidate, wantedSystem, wantedClient) Then Set SystemConnection = candidate : Exit Function
  Next
  Err.Clear
End Function

Set s = Nothing
exists = False
zstat = ""
dstat = ""
lstat = ""
reference = ""
plant = ""
sloc = ""
itemsState = "none"
countsState = "skipped"
countsMessage = ""
If WScript.Arguments.Count < 5 Then Err.Clear : Finish False, "arguments"
systemName = CreateObject("WScript.Shell").Environment("PROCESS")("COUNTPOINT_SAP_SYSTEM")
If Len(systemName) = 0 Then Finish False, "arguments"
outDir = WScript.Arguments(0)
outFile = WScript.Arguments(1)
docNo = Trim(WScript.Arguments(2))
year = Trim(WScript.Arguments(3))
wantCounts = (LCase(Trim(WScript.Arguments(4))) = "counts")
Set fso = CreateObject("Scripting.FileSystemObject")
If Err.Number <> 0 Then Err.Clear : Finish False, "arguments"
client = CreateObject("WScript.Shell").Environment("PROCESS")("COUNTPOINT_SAP_CLIENT")
If Len(client) = 0 Then Finish False, "arguments"
If Len(docNo) < 9 Or Len(docNo) > 10 Or Len(year) <> 4 Or Len(outFile) = 0 Then Finish False, "arguments"
If Not fso.FolderExists(outDir) Then Finish False, "out-dir-missing"
If fso.FileExists(outDir & "\" & outFile) Then fso.DeleteFile outDir & "\" & outFile
Set items = CreateObject("Scripting.Dictionary")
Err.Clear

Set app = GetObject("SAPGUI").GetScriptingEngine
If Err.Number <> 0 Then Err.Clear : Finish False, "sap-not-running"
' Only a connection to the system and client CountPoint is set to; never the first one that happens to be open.
Set conn = Nothing
Set conn = SystemConnection(app, systemName, client)
Err.Clear
If conn Is Nothing Then Finish False, "not-logged-in-" & systemName
OpenOwnSession
s.findById("wnd[0]").Iconify
Err.Clear
' SAP's messages ("does not exist", "blocks") are read in English.
Dim logonLanguage
logonLanguage = ""
logonLanguage = UCase(Trim(CStr(s.Info.Language)))
Err.Clear
If logonLanguage <> "EN" And logonLanguage <> "E" Then Finish False, "language-not-supported"

' MI03 (display): the items (F5, the overview), then the header.
s.findById("wnd[0]/tbar[0]/okcd").Text = "/nMI03"
s.findById("wnd[0]").sendVKey 0
WaitIdle
If Err.Number <> 0 Or s.Info.Transaction <> "MI03" Then Err.Clear : Finish False, "no-access-mi03"
firstScreen = ""
firstScreen = CStr(s.Info.ScreenNumber)
s.findById("wnd[0]/usr/ctxtRM07I-IBLNR").Text = docNo
s.findById("wnd[0]/usr/txtRM07I-GJAHR").Text = year
If Err.Number <> 0 Then Err.Clear : Finish False, "mi03-screen-changed"
s.findById("wnd[0]").sendVKey 5
WaitIdle
screenNo = ""
screenNo = CStr(s.Info.ScreenNumber)
If Err.Number <> 0 Or Len(screenNo) = 0 Then Err.Clear : Finish False, "read-failed"
If screenNo = firstScreen Then
  said = SbarText()
  ' A document SAP does not have stays on the first screen with "... does not exist".
  If Left(said, 2) = "E:" And InStr(LCase(said), "not exist") > 0 Then Finish True, said
  Finish False, "sap: " & said
End If
If Not ReadItems() Then Finish False, "items-unreadable"
exists = True
s.findById("wnd[0]/tbar[1]/btn[16]").press
WaitIdle
plant = FieldText("IKPF-WERKS")
If IsNull(plant) Then Err.Clear : exists = False : Finish False, "header-unreadable"
zstat = UCase(FieldText("IKPF-ZSTAT") & "")
dstat = UCase(FieldText("IKPF-DSTAT") & "")
lstat = UCase(FieldText("IKPF-LSTAT") & "")
reference = UCase(FieldText("IKPF-XBLNI") & "")
sloc = UCase(FieldText("IKPF-LGORT") & "")
Err.Clear
' Quantities and serial numbers only when asked for, and only while the document is counted and neither posted nor deleted.
If wantCounts And (zstat = "A" Or zstat = "X") And dstat <> "X" And lstat <> "X" Then ReadCounts
If Not SaveItems() Then Finish False, "write-failed"
itemsState = "saved"
Finish True, ""
