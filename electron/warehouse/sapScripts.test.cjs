// Every SAP and Outlook script compiles. VBScript compiles a whole file before it runs a line, so each script is run as a
// copy that quits right after "Option Explicit": a syntax error (e.g. a reserved word as a variable) fails here,
// and nothing ever reaches SAP or Outlook.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const childProcess = require('node:child_process')
const { defaultCscriptPath, SCRIPTS, WRITE_SCRIPTS } = require('./sapBridge.cjs')

const FOLDERS = [path.join(__dirname, 'sap'), path.join(__dirname, 'outlook')]
const scripts = FOLDERS.flatMap(folder => (fs.existsSync(folder) ? fs.readdirSync(folder).filter(name => name.endsWith('.vbs')).map(name => path.join(folder, name)) : []))
const cscript = process.platform === 'win32' ? defaultCscriptPath() : null

/** Runs `body` after the functions of <script> (everything before its main part), without SAP. */
function runFunctionsOf(script, body) {
  const source = fs.readFileSync(path.join(__dirname, 'sap', script), 'utf8')
  const functions = source.split(/\r?\n(?:systemName = WScript\.Arguments|If WScript\.Arguments\.Count)/)[0]
  assert.ok(functions.length < source.length && !functions.includes('GetObject("SAPGUI")'))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi04-test-'))
  const copy = path.join(dir, 'check.vbs')
  try {
    fs.writeFileSync(copy, `${functions}\r\nOn Error GoTo 0\r\n${body}`)
    const result = childProcess.spawnSync(cscript, ['//NoLogo', '//E:vbscript', copy], { encoding: 'utf8', windowsHide: true, timeout: 30000 })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.equal(result.stderr.trim(), '', 'no VBScript error')
    return result.stdout.trim().split(/\r?\n/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const runPidocCountFunctions = body => runFunctionsOf('pidoc-count.vbs', body)

test('every SAP and Outlook script compiles without running', { skip: !cscript || !fs.existsSync(cscript) }, () => {
  assert.ok(scripts.length >= 10, `${scripts.length} scripts`)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vbs-compile-'))
  try {
    for (const script of scripts) {
      const source = fs.readFileSync(script, 'utf8')
      assert.match(source, /^Option Explicit\r?$/m, `${path.basename(script)} has Option Explicit`)
      const copy = path.join(dir, path.basename(script))
      fs.writeFileSync(copy, source.replace(/^Option Explicit\r?$/m, 'Option Explicit\r\nWScript.Quit 0'), 'utf8')
      const result = childProcess.spawnSync(cscript, ['//NoLogo', '//E:vbscript', copy], { encoding: 'utf8', windowsHide: true, timeout: 15000 })
      assert.equal(result.status, 0, `${path.basename(script)}: ${(result.stdout + result.stderr).trim()}`)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('MI04 checks the whole serial list and refuses to replace different or partial SAP proposals', { skip: !cscript || !fs.existsSync(cscript) }, () => {
  const output = runPidocCountFunctions(`
WScript.Echo SerialMode("001,002", Array("", "", ""))
WScript.Echo SerialMode("001,002", Array("002", "001", ""))
WScript.Echo SerialMode("001,002", Array("003", "001"))
WScript.Echo SerialMode("001,002", Array("001", ""))
WScript.Echo SerialMode("001,002", Array("001", "001"))
WScript.Echo SerialMode("001,002", Array(""))
WScript.Echo SerialMode("001,002", Array("001", "002", "003"))
`)
  assert.deepEqual(output, ['fill', 'keep', 'stop', 'stop', 'stop', 'stop', 'stop'])
})

// SAP's "Maintain Serial Numbers" table as QS4 showed it: cell ids count from the first row shown, and a scroll position
// past the scrollbar's maximum is ignored (27 rows, 16 shown, maximum 11).
const FAKE_SERIAL_TABLE = `
Class FakeBar
  Public table, Maximum, refuse
  Public Property Get Position()
    Position = table.top
  End Property
  Public Property Let Position(value)
    If value <= Maximum And Not refuse Then table.top = value
  End Property
End Class
Class FakeCell
  Public table, shownRow
  Public Property Get Text()
    Text = table.rows.Item(table.top + shownRow)
  End Property
  Public Property Let Text(value)
    table.rows.Item(table.top + shownRow) = value
  End Property
End Class
Class FakeTable
  Public rows, top, RowCount, VisibleRowCount, VerticalScrollbar
  Public Function findById(id)
    Dim cell
    Set cell = New FakeCell
    Set cell.table = Me
    cell.shownRow = CLng(Mid(id, InStr(id, ",") + 1, InStr(id, "]") - InStr(id, ",") - 1))
    If cell.shownRow >= VisibleRowCount Then Err.Raise 619
    Set findById = cell
  End Function
End Class
Class FakeSapSession
  Public Busy, table
  Public Function findById(id)
    Set findById = table
  End Function
End Class
Function FakeSerialTable(total, shown, filledRows)
  Dim t, k
  Set t = New FakeTable
  Set t.rows = CreateObject("Scripting.Dictionary")
  For k = 0 To total - 1
    If k < filledRows Then t.rows.Item(k) = "S" & (100 + k) Else t.rows.Item(k) = ""
  Next
  t.top = 0
  t.RowCount = total
  t.VisibleRowCount = shown
  Set t.VerticalScrollbar = New FakeBar
  Set t.VerticalScrollbar.table = t
  t.VerticalScrollbar.Maximum = total - shown
  t.VerticalScrollbar.refuse = False
  Set s = New FakeSapSession
  s.Busy = False
  Set s.table = t
  Set FakeSerialTable = t
End Function
Function Joined(values)
  If IsArray(values) Then Joined = Join(values, ",") Else Joined = "none"
End Function
Function Numbers(count)
  Dim k, list()
  ReDim list(count - 1)
  For k = 0 To count - 1
    list(k) = "N" & (200 + k)
  Next
  Numbers = list
End Function
`

test('MI04 serial dialog: every row is read and filled page by page, as SAP scrolls its table', { skip: !cscript || !fs.existsSync(cscript) }, () => {
  const output = runPidocCountFunctions(`${FAKE_SERIAL_TABLE}
Dim t, typed
Set t = FakeSerialTable(27, 16, 12)
WScript.Echo Joined(SerialTableValues(Empty)) & "|" & t.top
Set t = FakeSerialTable(40, 16, 0)
typed = SerialTableValues(Numbers(30))
WScript.Echo Joined(SerialTableValues(Empty)) & "|" & t.top
Set t = FakeSerialTable(27, 16, 0)
WScript.Echo Joined(SerialTableValues(Numbers(28)))
Set t = FakeSerialTable(27, 16, 12)
t.VerticalScrollbar.refuse = True
WScript.Echo Joined(SerialTableValues(Empty))
`)
  const rows = (filled, total, prefix, start) => Array.from({ length: total }, (_, index) => (index < filled ? `${prefix}${start + index}` : '')).join(',')
  assert.deepEqual(output, [
    `${rows(12, 27, 'S', 100)}|0`,
    `${rows(30, 40, 'N', 200)}|0`,
    'none',
    'none',
  ])
})

// A popup that F12 does not close keeps /i from the session (QS4: F12 on the serial number dialog asks for a
// confirmation that does not take F12). The session must still be closed: a leftover MI04 or MI05 window keeps the
// document locked and could be saved by hand.
test('pidoc-count closes its own session from the connection when a popup keeps /i out', { skip: !cscript || !fs.existsSync(cscript) }, () => {
  const output = runPidocCountFunctions(`
Class FakeList
  Public Count, first
  Public Default Function Item(k)
    Set Item = first
  End Function
End Class
Class FakeWindow
  Public owner, index
  Public Property Let Text(value)
    owner.command = value
  End Property
  Public Sub sendVKey(key)
    If index = 0 Then
      If owner.Children.Count > 1 Then Err.Raise 619
      If owner.command = "/i" Then owner.connection.Children.Count = 0
    ElseIf index = 1 Then
      owner.Children.Count = 3
    Else
      Err.Raise 619
    End If
  End Sub
End Class
Class FakeSession
  Public Id, Busy, Children, command, connection
  Public Function findById(path)
    Dim w
    Set w = New FakeWindow
    Set w.owner = Me
    w.index = CLng(Mid(path, 5, 1))
    Set findById = w
  End Function
End Class
Class FakeConnection
  Public Children, closed
  Public Sub CloseSession(id)
    closed = id
    Children.Count = 0
  End Sub
End Class
Set conn = New FakeConnection
Set conn.Children = New FakeList
Set s = New FakeSession
Set s.Children = New FakeList
s.Children.Count = 2
s.Id = "/app/con[0]/ses[1]"
s.Busy = False
Set s.connection = conn
conn.Children.Count = 1
Set conn.Children.first = s
ownId = s.Id
CloseOwnSession
WScript.Echo conn.closed & "|" & conn.Children.Count
`)
  assert.deepEqual(output, ['/app/con[0]/ses[1]|0'])
})

// After a timeout the popups are cancelled before the items are read back. SAP may answer F12 with a popup that does not
// take F12, so cancelling gives up after a few tries instead of pressing F12 for ever.
test('pidoc-count gives up cancelling a popup that F12 does not close', { skip: !cscript || !fs.existsSync(cscript) }, () => {
  const output = runPidocCountFunctions(`
Class FakeList
  Public Count
End Class
Class FakeWindow
  Public owner
  Public Sub sendVKey(key)
    owner.presses = owner.presses + 1
  End Sub
End Class
Class FakeSession
  Public Busy, Children, presses
  Public Function findById(path)
    Dim w
    Set w = New FakeWindow
    Set w.owner = Me
    Set findById = w
  End Function
End Class
Set s = New FakeSession
Set s.Children = New FakeList
s.Children.Count = 2
s.Busy = False
s.presses = 0
CancelPopups
WScript.Echo s.presses
`)
  assert.deepEqual(output, ['5'])
})

// MI04 with blocked serial numbers was switched on in PS4 on 15.12.2026. Run for real against a system no SAP GUI has
// (XS4, client 999): the input is read and accepted, and the script stops only at the connection, never in SAP.
test('pidoc-count takes blocked serial lines for whatever system CountPoint is set to', { skip: !cscript || !fs.existsSync(cscript) }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi04-ps4-'))
  try {
    fs.writeFileSync(path.join(dir, 'count.txt'), 'R1\t2\tA1,A2\r\nR2\t0\t')
    const result = childProcess.spawnSync(cscript, ['//NoLogo', '//E:vbscript', path.join(__dirname, 'sap', 'pidoc-count.vbs'), 'XS4', '105000894', '2026', dir, 'count.txt', '1'], {
      encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, COUNTPOINT_SAP_SYSTEM: 'XS4', COUNTPOINT_SAP_CLIENT: '999' },
    })
    const answer = JSON.parse(result.stdout.trim().split(/\r?\n/).pop())
    assert.equal(answer.ok, false)
    assert.ok(['not-logged-in-XS4', 'sap-not-running'].includes(answer.error), answer.error)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// MI05 holds a document while it is open, so a status read and the check after Save can meet each other. OpenMi05 is
// the same text in pidoc-count.vbs and pidoc-status.vbs (sapPiDocs.test.cjs checks that).
test('OpenMi05 opens the document in MI05, says what SAP said, and tries a document another session holds again', { skip: !cscript || !fs.existsSync(cscript) }, () => {
  const output = runPidocCountFunctions(`
Class FakeInfo
  Public Transaction, ScreenNumber
End Class
Class FakeCount
  Public Count
End Class
Class FakeField
  Public owner, name
  Public Property Let Text(value)
    If name = "okcd" Then owner.command = value
  End Property
  Public Property Get Text()
    Text = owner.message
  End Property
  Public Property Get MessageType()
    MessageType = owner.kind
  End Property
  Public Sub sendVKey(key)
    owner.Enter
  End Sub
End Class
Class FakeMi05
  Public Busy, Info, Children, command, access, locks, message, kind, opened
  Public Function findById(id)
    Dim f
    Set f = New FakeField
    Set f.owner = Me
    f.name = ""
    If InStr(id, "okcd") > 0 Then f.name = "okcd"
    Set findById = f
  End Function
  Public Sub Enter()
    If command = "/nMI05" Then
      command = ""
      message = ""
      kind = ""
      If access Then Info.Transaction = "MI05" : Info.ScreenNumber = "700" : opened = opened + 1
    ElseIf Info.Transaction = "MI05" And Info.ScreenNumber = "700" Then
      If locks > 0 Then
        locks = locks - 1
        kind = "E"
        message = "User D00K418 blocks physical inventory document 105000917 2026"
      Else
        Info.ScreenNumber = "731"
      End If
    End If
  End Sub
End Class
Function FakeSession(hasAccess, lockedTimes)
  Set s = New FakeMi05
  s.Busy = False
  Set s.Info = New FakeInfo
  s.Info.Transaction = "SESSION_MANAGER"
  s.Info.ScreenNumber = "100"
  Set s.Children = New FakeCount
  s.Children.Count = 1
  s.access = hasAccess
  s.locks = lockedTimes
  s.opened = 0
End Function
docNo = "105000917"
year = "2026"
FakeSession True, 0
WScript.Echo "[" & OpenMi05(1) & "]" & s.opened
FakeSession True, 1
WScript.Echo "[" & OpenMi05(1) & "]" & s.opened
FakeSession True, 1
WScript.Echo "[" & OpenMi05(2) & "]" & s.opened
FakeSession False, 0
WScript.Echo "[" & OpenMi05(3) & "]" & s.opened
`)
  assert.deepEqual(output, [
    '[]1',
    '[E: User D00K418 blocks physical inventory document 105000917 2026]1',
    '[]2',
    '[no-access]0',
  ])
})

// QS4 29.12.2026: MI05 has no "Change Serial Numbers Entered" button when no item of the document has serial numbers.
test('Tjek i SAP reads a document without serial numbers: MI05 has no serial number button then', { skip: !cscript || !fs.existsSync(cscript) }, () => {
  const output = runFunctionsOf('pidoc-status.vbs', `
Class FakeCount
  Public Count
End Class
Class FakeControl
  Public broken
  Public Sub SetFocus()
  End Sub
  Public Sub press()
    If broken Then Err.Raise 613, "SAP", "The method got an invalid argument."
  End Sub
  Public Property Get Text()
    Text = ""
  End Property
  Public Property Get MessageType()
    MessageType = ""
  End Property
End Class
Class FakeMi05
  Public Busy, Children, hasButton, brokenButton
  Public Function findById(id)
    If InStr(id, "tbar[1]/btn[25]") > 0 And Not hasButton Then Err.Raise 619, "SAP", "The control could not be found by id."
    Dim c
    Set c = New FakeControl
    c.broken = (InStr(id, "tbar[1]/btn[25]") > 0) And brokenButton
    Set findById = c
  End Function
End Class
Dim item
Sub Read(hasButton, brokenButton)
  Set s = New FakeMi05
  s.Busy = False
  Set s.Children = New FakeCount
  s.Children.Count = 1
  s.hasButton = hasButton
  s.brokenButton = brokenButton
  countsMessage = ""
  Set item = New ItemInfo
  item.material = "R133-0036"
  item.counted = "67"
  WScript.Echo CStr(ReadSerials(0, item) = True) & "|" & item.serialCount & "|" & item.serials & "|" & countsMessage
End Sub
Read False, False
Read True, False
Read True, True
`)
  assert.deepEqual(output.map(line => line.replace(/^(True|Sand)\|/, 'read|').replace(/^(False|Falsk)\|/, 'stopped|')), [
    'read|||',
    'read|||',
    'stopped|||dialog-unreadable: R133-0036',
  ])
})

test('every script that gives the user an SAP window opens it in full size first', () => {  const handsOver = scripts.filter(file => fs.readFileSync(file, 'utf8').includes('""stage"":""waiting""'))
  assert.deepEqual(handsOver.map(file => path.basename(file)).sort(), ['pidoc-count.vbs', 'pidoc-create.vbs', 'pidoc-delete.vbs', 'pidoc-post.vbs', 'pidoc-print.vbs', 'pidoc-serials.vbs'])
  // "Vis i SAP" leaves its window open for the user without waiting.
  for (const file of [...handsOver, path.join(__dirname, 'sap', 'sap-show.vbs')]) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
    const waiting = lines.findIndex(line => line.includes('""stage"":""waiting""'))
    const given = waiting === -1 ? lines.findLastIndex(line => line.trim() === 'Finish True, ""') : waiting
    const sizes = lines.slice(0, given).filter(line => /^s\.findById\("wnd\[0\]"\)\.(Maximize|Restore|Iconify)$/.test(line.trim()))
    assert.match(sizes.at(-1) || 'no window size set', /\.Maximize$/, path.basename(file))
  }
})

// QS4 29.12.2026: a window that comes up full size during MI31's test run looks like the user's turn, and F8 there makes
// a batch input session instead of the document.
test('MI31 is prepared and test-run minimized: the user only sees the window that waits for F8', () => {
  const lines = fs.readFileSync(path.join(__dirname, 'sap', 'pidoc-create.vbs'), 'utf8').split(/\r?\n/).map(line => line.trim())
  const opened = lines.indexOf('OpenOwnSession')
  const mi31 = lines.indexOf('s.findById("wnd[0]/tbar[0]/okcd").Text = "/nMI31"')
  const shown = lines.indexOf('s.findById("wnd[0]").Maximize')
  assert.ok(opened > 0 && opened < mi31 && mi31 < shown)
  assert.deepEqual(lines.slice(opened, shown).filter(line => /\.(Iconify|Restore|Maximize)$/.test(line)), ['s.findById("wnd[0]").Iconify', 's.findById("wnd[0]").Restore'])
  assert.ok(lines.indexOf('s.findById("wnd[0]").Iconify') < mi31)
})
test('zms-cons-info.vbs is there and is a read script', () => {
  assert.equal(SCRIPTS['zms-cons-info'], 'zms-cons-info.vbs')
  assert.ok(!Object.hasOwn(WRITE_SCRIPTS, 'zms-cons-info'))
  assert.ok(fs.existsSync(path.join(__dirname, 'sap', 'zms-cons-info.vbs')))
})
