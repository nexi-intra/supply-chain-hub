' CountPoint - enter counted quantities on a PI document in MI04 (CHANGES SAP once the user presses Save).
' Usage: pidoc-count.vbs <system> <docNo> <year> <outDir> <inFile> <waitSeconds>
'   inFile = material<TAB>quantity per line; blocked serial items add <TAB>comma-separated short serials.
' Opens its OWN session on <system> (refuses any other), fills every item of the document (all pages), and WAITS for the
' user to press Save. Then reads the items again in ZMS_COUNT_SERIAL (display only) and checks they are counted; also
' when the wait times out, as the user may have saved and left the screen. Serial items are also read in MI05, where
' SAP shows the serial numbers it saved (ZMS_COUNT_SERIAL does not count serial numbers entered in MI04).
' Output: {"ok":true,"message":"..","items":N,"verifiedSerialItems":N} or {"ok":false,"error":".."}, with
' "timedOut":true after a timeout. "serials-differ: <materials>": SAP saved other serial numbers than the ones sent.
Option Explicit
On Error Resume Next

Const SUB_AREA = "wnd[0]/usr/sub:SAPMM07I:0731/"
Dim systemName, docNo, year, outDir, inFile, waitSeconds, app, conn, base, s, i, before, beforeIds, ownId, client
Dim fso, text, lines, parts, wanted, filled, r, field, material, qty, page, message, list, row, wrong, timedOut
Dim serialLists, confirmed, differ, serialOk

Function JsonText(value)
  Dim t
  t = CStr(value)
  t = Replace(t, "\", "\\")
  t = Replace(t, """", "\""")
  t = Replace(t, vbCr, " ")
  t = Replace(t, vbLf, " ")
  JsonText = """" & t & """"
End Function

Sub Finish(ok, text, extra)
  Dim tail
  CloseOwnSession
  tail = extra
  If timedOut Then tail = tail & ",""timedOut"":true"
  If ok Then
    WScript.StdOut.WriteLine "{""ok"":true,""message"":" & JsonText(text) & tail & "}"
  Else
    WScript.StdOut.WriteLine "{""ok"":false,""error"":" & JsonText(text) & tail & "}"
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

' Never overwrite an SAP proposal. Accept only a full set or enough empty fields.
Function SerialMode(csv, values)
  Dim remaining, number, total, seen
  SerialMode = "stop"
  Set remaining = CreateObject("Scripting.Dictionary")
  For Each number In Split(csv, ",")
    If Len(number) = 0 Or remaining.Exists(number) Then Exit Function
    remaining.Add number, True
  Next
  total = remaining.Count
  If total = 0 Or UBound(values) + 1 < total Then Exit Function
  For Each number In values
    seen = UCase(Trim(number))
    If Len(seen) > 0 Then
      If Not remaining.Exists(seen) Then Exit Function
      remaining.Remove seen
    End If
  Next
  If remaining.Count = total Then SerialMode = "fill"
  If remaining.Count = 0 Then SerialMode = "keep"
End Function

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

' The serial number dialogs SAP opens after Enter, one at a time: each must be the dialog of a serial item of this
' document, shown once. An empty list is filled with the serials of the day and read back; a list that already has
' exactly them is kept. Anything else stops before the user gets SAP.
Function ConfirmSerialDialogs()
  Dim popup, code, values
  ConfirmSerialDialogs = False
  Do While s.Children.Count > 1
    If s.Children.Count <> 2 Or s.Info.Transaction <> "MI04" Then Exit Function
    Set popup = s.findById("wnd[1]")
    If InStr(LCase(popup.Text), "serial") = 0 Then Exit Function
    code = UCase(Trim(s.findById("wnd[1]/usr/ctxtRIPW0-MATNR").Text))
    If Not serialLists.Exists(code) Or Not filled.Exists(code) Or confirmed.Exists(code) Then Exit Function
    values = SerialTableValues(Empty)
    If Not IsArray(values) Then Exit Function
    Select Case SerialMode(serialLists(code), values)
      Case "keep"
      Case "fill"
        values = SerialTableValues(Split(serialLists(code), ","))
        If Not IsArray(values) Then Exit Function
        values = SerialTableValues(Empty)
        If Not IsArray(values) Then Exit Function
        If SerialMode(serialLists(code), values) <> "keep" Then Exit Function
      Case Else
        Exit Function
    End Select
    confirmed.Add code, True
    popup.sendVKey 0
    WaitIdle
  Loop
  If s.Info.Transaction <> "MI04" Or CStr(s.Info.ScreenNumber) <> "731" Then Exit Function
  For Each code In filled.Keys
    If wanted(code) > 0 And Not confirmed.Exists(code) Then Exit Function
  Next
  ConfirmSerialDialogs = True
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

' After Save: the serial numbers SAP saved, read in MI05 with "Change Serial Numbers Entered" (cursor on the item's
' line number). ZMS_COUNT_SERIAL does not count serial numbers entered in MI04. Each dialog is left with Continue,
' nothing is changed, and the session is closed without Save. Returns the serial items whose saved serial numbers are
' not exactly the ones sent ("" when all are), or "?" when SAP cannot be read.
Function SavedSerialsDiffer()
  On Error Resume Next
  Dim checked, differ, pageNo, rowNo, code, shownCode, count, values, mode, state
  SavedSerialsDiffer = "?"
  Set checked = CreateObject("Scripting.Dictionary")
  differ = ""
  Err.Clear
  ' A document another session holds (e.g. a status read in MI05) is waited for up to a minute.
  If Len(OpenMi05(12)) > 0 Then Exit Function
  For pageNo = 1 To 100
    For rowNo = 0 To 60 Step 2
      code = ""
      code = UCase(Trim(s.findById(SUB_AREA & "ctxtISEG-MATNR[" & rowNo & ",5]").Text))
      If Err.Number <> 0 Then Err.Clear : Exit For
      If serialLists.Exists(code) And Not checked.Exists(code) Then
        If wanted(code) > 0 Then
          s.findById(SUB_AREA & "txtRM07I-ZEILI[" & rowNo & ",0]").SetFocus
          s.findById("wnd[0]/tbar[1]/btn[25]").press
          WaitIdle
          shownCode = ""
          count = ""
          shownCode = UCase(Trim(s.findById("wnd[1]/usr/ctxtRIPW0-MATNR").Text))
          count = Replace(Replace(Trim(s.findById("wnd[1]/usr/txtRIPW0-ANZSER").Text), ".", ""), ",", "")
          If Err.Number <> 0 Or shownCode <> code Then Err.Clear : Exit Function
          values = SerialTableValues(Empty)
          If Not IsArray(values) Then Exit Function
          mode = ""
          mode = SerialMode(serialLists(code), values)
          If Err.Number <> 0 Then Err.Clear : Exit Function
          If count <> CStr(wanted(code)) Or mode <> "keep" Then differ = differ & code & " "
          s.findById("wnd[1]").sendVKey 0
          WaitIdle
          state = ""
          state = CStr(s.Info.ScreenNumber) & " " & s.Children.Count
          If Err.Number <> 0 Or state <> "731 1" Then Err.Clear : Exit Function
        End If
        checked.Add code, True
      End If
    Next
    If checked.Count >= serialLists.Count Then Exit For
    s.findById("wnd[0]").sendVKey 82
    WaitIdle
    If Err.Number <> 0 Then Err.Clear : Exit For
  Next
  If checked.Count <> serialLists.Count Then Exit Function
  SavedSerialsDiffer = differ
End Function

systemName = WScript.Arguments(0)
docNo = WScript.Arguments(1)
year = WScript.Arguments(2)
outDir = WScript.Arguments(3)
inFile = WScript.Arguments(4)
waitSeconds = CLng(WScript.Arguments(5))
Set s = Nothing
timedOut = False
Set fso = CreateObject("Scripting.FileSystemObject")
If Err.Number <> 0 Then Err.Clear : Finish False, "arguments", ""
client = CreateObject("WScript.Shell").Environment("PROCESS")("COUNTPOINT_SAP_CLIENT")
If Len(client) = 0 Then Finish False, "arguments", ""
If Len(docNo) < 9 Or Len(docNo) > 10 Or Len(year) <> 4 Then Finish False, "arguments", ""
text = fso.OpenTextFile(outDir & "\" & inFile, 1).ReadAll
If Err.Number <> 0 Then Err.Clear : Finish False, "in-file-missing", ""
Set wanted = CreateObject("Scripting.Dictionary")
Set serialLists = CreateObject("Scripting.Dictionary")
Set confirmed = CreateObject("Scripting.Dictionary")
lines = Split(Replace(text, vbCr, ""), vbLf)
For i = 0 To UBound(lines)
  parts = Split(lines(i), vbTab)
  If UBound(parts) < 1 Or UBound(parts) > 2 Then Finish False, "in-file-invalid", ""
  material = UCase(Trim(parts(0)))
  qty = CLng(Trim(parts(1)))
  If Len(material) = 0 Or qty < 0 Or wanted.Exists(material) Then Finish False, "in-file-invalid", ""
  wanted.Add material, qty
  If UBound(parts) = 2 Then
    If UBound(Split(parts(2), ",")) + 1 <> qty Then Finish False, "in-file-invalid", ""
    serialLists.Add material, parts(2)
  End If
Next
If Err.Number <> 0 Or wanted.Count = 0 Then Err.Clear : Finish False, "in-file-invalid", ""
If serialLists.Count > 0 And serialLists.Count <> wanted.Count Then Finish False, "in-file-invalid", ""

Set app = GetObject("SAPGUI").GetScriptingEngine
If Err.Number <> 0 Then Err.Clear : Finish False, "sap-not-running", ""
Set conn = Nothing
Set conn = SystemConnection(app, systemName, client)
Err.Clear
If conn Is Nothing Then Finish False, "not-logged-in-" & systemName, ""
Set base = Nothing
For i = 0 To conn.Children.Count - 1
  If Not conn.Children(CInt(i)).Busy Then Set base = conn.Children(CInt(i)) : Exit For
Next
If base Is Nothing Then Finish False, "sap-busy", ""
before = conn.Children.Count
beforeIds = "|"
For i = 0 To conn.Children.Count - 1
  beforeIds = beforeIds & conn.Children(CInt(i)).Id & "|"
Next
base.CreateSession
For i = 1 To 300
  If conn.Children.Count > before Then Exit For
  WScript.Sleep 100
Next
WScript.Sleep 300
For i = 0 To conn.Children.Count - 1
  If InStr(beforeIds, "|" & conn.Children(CInt(i)).Id & "|") = 0 Then Set s = conn.Children(CInt(i))
Next
If s Is Nothing Then Err.Clear : Finish False, "session-not-created", ""
' The session is tracked (and closed at the end) by its id: one whose id cannot be read is closed right away.
Err.Clear
ownId = ""
ownId = CStr(s.Id)
If Err.Number <> 0 Or Len(ownId) = 0 Then
  Err.Clear
  s.findById("wnd[0]/tbar[0]/okcd").Text = "/i"
  s.findById("wnd[0]").sendVKey 0
  Set s = Nothing
  Finish False, "session-not-created", ""
End If
WaitIdle
If s.Info.SystemName <> systemName Or s.Info.Client <> client Then Finish False, "wrong-system", ""
Err.Clear
' Like the other PI scripts, this one only runs on an English logon (SAP's messages are passed on as read), so nothing
' is filled unless the session is in English.
Dim logonLanguage
logonLanguage = ""
logonLanguage = UCase(Trim(CStr(s.Info.Language)))
Err.Clear
If logonLanguage <> "EN" And logonLanguage <> "E" Then Finish False, "language-not-supported", ""

s.findById("wnd[0]/tbar[0]/okcd").Text = "/nMI04"
s.findById("wnd[0]").sendVKey 0
WaitIdle
If Err.Number <> 0 Or s.Info.Transaction <> "MI04" Then Err.Clear : Finish False, "no-access-mi04", ""
s.findById("wnd[0]/usr/ctxtRM07I-IBLNR").Text = docNo
s.findById("wnd[0]/usr/txtRM07I-GJAHR").Text = year
s.findById("wnd[0]").sendVKey 0
WaitIdle
' Warnings (e.g. M7 730: count date differs from the planned date) are confirmed with Enter; errors stop.
For i = 1 To 3
  If CStr(s.Info.ScreenNumber) <> "701" Then Exit For
  If s.findById("wnd[0]/sbar").MessageType <> "W" Then Exit For
  s.findById("wnd[0]").sendVKey 0
  WaitIdle
Next
If CStr(s.Info.ScreenNumber) <> "731" Then Err.Clear : Finish False, "sap: " & s.findById("wnd[0]/sbar").Text, ""

' Every page: each item takes two screen rows (material, then description).
Set filled = CreateObject("Scripting.Dictionary")
For page = 1 To 100
  For r = 0 To 60 Step 2
    Set field = s.findById(SUB_AREA & "ctxtISEG-MATNR[" & r & ",5]")
    If Err.Number <> 0 Then Err.Clear : Exit For
    material = UCase(Trim(field.Text))
    If Len(material) > 0 And Not filled.Exists(material) Then
      If Not wanted.Exists(material) Then Finish False, "unexpected-material: " & material, ""
      qty = wanted(material)
      If qty = 0 Then
        s.findById(SUB_AREA & "txtISEG-ERFMG[" & r & ",77]").Text = ""
        s.findById(SUB_AREA & "chkISEG-XNULL[" & r & ",112]").Selected = True
      Else
        s.findById(SUB_AREA & "txtISEG-ERFMG[" & r & ",77]").Text = CStr(qty)
        s.findById(SUB_AREA & "chkISEG-XNULL[" & r & ",112]").Selected = False
      End If
      If Err.Number <> 0 Then Err.Clear : Finish False, "fill-failed: " & material, ""
      filled(material) = qty
    End If
  Next
  If filled.Count >= wanted.Count Then Exit For
  ' Enter confirms the page, Page Down shows the next items.
  s.findById("wnd[0]").sendVKey 0
  WaitIdle
  If serialLists.Count > 0 Then
    serialOk = False
    serialOk = ConfirmSerialDialogs()
    If Err.Number <> 0 Or Not serialOk Then Err.Clear : Finish False, "serial-dialog-unrecognized", ""
  End If
  s.findById("wnd[0]").sendVKey 82
  WaitIdle
  If Err.Number <> 0 Then Err.Clear : Exit For
Next
If filled.Count <> wanted.Count Then Finish False, "items-not-found", ""
s.findById("wnd[0]").sendVKey 0
WaitIdle
If serialLists.Count > 0 Then
  serialOk = False
  serialOk = ConfirmSerialDialogs()
  If Err.Number <> 0 Or Not serialOk Then Err.Clear : Finish False, "serial-dialog-unrecognized", ""
End If
If s.findById("wnd[0]/sbar").MessageType = "E" Then Finish False, "sap: " & s.findById("wnd[0]/sbar").Text, ""
Err.Clear

' Hand over to the user: Save.
s.findById("wnd[0]").Restore
s.findById("wnd[0]").SetFocus
WScript.StdOut.WriteLine "{""stage"":""waiting""}"
For i = 1 To waitSeconds * 2
  WScript.Sleep 500
  If Not SessionOpen() Then Set s = Nothing : Finish False, "cancelled", ""
  If Not s.Busy Then
    If CStr(s.Info.ScreenNumber) = "701" Then Exit For
  End If
  Err.Clear
Next
If i > waitSeconds * 2 Then
  ' No Save seen in time: the user may have saved and gone on to another screen. Open popups are cancelled (as
  ' CloseOwnSession does; nothing is saved by that) and the items are read back below, so the answer is what SAP has.
  timedOut = True
  WaitIdle
  Err.Clear
  Do While s.Children.Count > 1
    s.findById("wnd[" & (s.Children.Count - 1) & "]").sendVKey 12
    WaitIdle
    If Err.Number <> 0 Then Exit Do
  Loop
  Err.Clear
End If
WaitIdle
message = s.findById("wnd[0]/sbar").Text

' Read the items back (display only) and check every one is counted with the right quantity.
s.findById("wnd[0]/tbar[0]/okcd").Text = "/nZMS_COUNT_SERIAL"
s.findById("wnd[0]").sendVKey 0
WaitIdle
s.findById("wnd[0]/usr/ctxtP_IBLNR").Text = docNo
s.findById("wnd[0]/usr/txtP_GJAHR").Text = year
s.findById("wnd[0]").sendVKey 8
WaitIdle
Set list = s.findById("wnd[0]/usr/cntlGRID1/shellcont/shell")
If Err.Number <> 0 Then Err.Clear : Finish False, "verify-failed", ""
wrong = ""
For row = 0 To list.RowCount - 1
  material = UCase(list.GetCellValue(row, "MATNR"))
  If wanted.Exists(material) Then
    If list.GetCellValue(row, "XZAEL") <> "X" Or CDbl(list.GetCellValue(row, "MENGE")) <> wanted(material) Then wrong = wrong & material & " "
  End If
Next
If Err.Number <> 0 Then Err.Clear : Finish False, "verify-failed", ""
If Len(wrong) > 0 Then Finish False, "not-counted: " & Trim(wrong), ""
If serialLists.Count > 0 Then
  differ = "?"
  differ = SavedSerialsDiffer()
  Err.Clear
  If differ = "?" Then Finish False, "verify-failed", ""
  If Len(differ) > 0 Then Finish False, "serials-differ: " & Trim(differ), ""
End If
Finish True, message, ",""items"":" & wanted.Count & ",""verifiedSerialItems"":" & serialLists.Count
