const test = require('node:test')
const assert = require('node:assert/strict')
const { createPiDocService } = require('./piDocService.cjs')

const MONA = { email: 'Mona@x', fullName: 'Mona', role: 'manager', team: 'TCD' }
const ANNA = { email: 'anna@x', fullName: 'Anna', role: 'user', team: 'TCD' }
const row = (material, kind, extra = {}) => ({ material, description: material, kind, sloc: 'D000', stockType: 'unrestricted', serialManaged: kind !== 'accessory', status: 'approved', ...extra })
const ROWS = [row('INT1-0', 'new'), row('R1', 'accessory'), row('R2', 'accessory'), row('R3', 'accessory', { status: 'open' })]

function setup({ createResult = { docs: [{ docNo: '105000900', materials: ['R1', 'R2'] }], missing: [] }, roleOf = user => (user.email === 'anna@x' ? 'admin' : 'manager') } = {}) {
  let stored = {}
  const calls = []
  let clock = Date.UTC(2026, 9, 19)
  let counter = 0
  const repo = {
    getPiDocs: async () => structuredClone(stored),
    changePiDocs: async (team, id, change) => { const { all, result } = change(structuredClone(stored)); stored = all; return result },
  }
  const writer = {
    createDocument: async request => { calls.push(['create', request, structuredClone(stored)]); if (createResult instanceof Error) throw createResult; return createResult },
    printDocument: async request => { calls.push(['print', request]); return { message: 'Print request completed' } },
  }
  const service = createPiDocService({ counts: { countDoc: async () => ({ rows: ROWS }) }, repo, roles: { roleOf: async user => roleOf(user) }, writer, system: 'QS4', now: () => clock, newReference: () => `CPREF${++counter}` })
  return { service, calls, stored: () => stored, tick: ms => { clock += ms } }
}

test('a manager creates one document for several accessories; it is reserved while SAP waits for F8', async () => {
  const { service, calls, stored } = setup()
  const result = await service.create(MONA, 'c1', { materials: ['R1', 'R2'], sloc: 'D000', stockType: 'unrestricted' })
  assert.deepEqual(result.created, ['105000900'])
  assert.deepEqual(calls[0][1], { sloc: 'D000', stockType: 'unrestricted', reference: 'CPREF1', materials: ['R1', 'R2'] })
  assert.equal(calls[0][2].CPREF1.status, 'creating', 'reserved during the SAP step')
  const doc = stored()['105000900']
  assert.deepEqual([doc.status, doc.year, doc.reference, doc.kind, doc.transaction, doc.createdBy.email, doc.lines.map(line => line.material)], ['created', '2026', 'CPREF1', 'accessory', 'MI04', 'mona@x', ['R1', 'R2']])
  assert.equal(stored().CPREF1, undefined)
  assert.deepEqual([result.docs[0].next, result.docs[0].canNext], ['print', true])
  await assert.rejects(service.create(MONA, 'c1', { materials: ['R1'], sloc: 'D000', stockType: 'unrestricted' }), { code: 'PIDOC_EXISTS' })
})

test('SAP splitting into several documents gives one CountPoint document each', async () => {
  const { service, stored } = setup({ createResult: { docs: [{ docNo: '105000901', materials: ['R1'] }, { docNo: '105000902', materials: ['R2'] }], missing: [] } })
  await service.create(MONA, 'c1', { materials: ['R1', 'R2'], sloc: 'D000', stockType: 'unrestricted' })
  assert.deepEqual(Object.keys(stored()).sort(), ['105000901', '105000902'])
  assert.deepEqual(stored()['105000902'].lines.map(line => line.material), ['R2'])
})

test('a failed or cancelled SAP step before F8 frees the materials again', async () => {
  for (const code of ['PIDOC_CANCELLED', 'PIDOC_TIMEOUT', 'PIDOC_NOT_POSSIBLE', 'SAP_NOT_READY']) {
    const { service, stored } = setup({ createResult: Object.assign(new Error('x'), { code }) })
    await assert.rejects(service.create(MONA, 'c1', { materials: ['R1'], sloc: 'D000', stockType: 'unrestricted' }), { code })
    assert.deepEqual(stored(), {}, code)
  }
})

test('a document is not created in SAP for a count deleted meanwhile', async () => {
  let stored = {}
  let deleted = false
  const created = []
  const repo = {
    getPiDocs: async () => structuredClone(stored),
    // The count is deleted on another PC right after the reservation is written.
    changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all; deleted = true },
    // Read past the 3 s read cache: a cached index may not have the tombstone yet.
    isDeleted: async (team, id, options) => options?.fresh === true && deleted,
  }
  const writer = { createDocument: async request => { created.push(request); return { docs: [{ docNo: '105000905', materials: ['R1'] }], missing: [] } } }
  const service = createPiDocService({ counts: { countDoc: async () => ({ rows: ROWS }) }, repo, roles: { roleOf: async () => 'manager' }, writer, system: 'QS4' })
  await assert.rejects(service.create(MONA, 'c1', { materials: ['R1'], sloc: 'D000', stockType: 'unrestricted' }), { code: 'COUNT_DELETED' })
  assert.deepEqual(created, [], 'SAP is never asked')
})

test('a posted document marks its materials "Bogført i SAP" when the mark is missing, once a manager sees the documents', async () => {
  const stored = {
    D1: { id: 'D1', docNo: '105000920', year: '2026', status: 'posted', sloc: 'D000', stockType: 'unrestricted', lines: [{ material: 'R1' }, { material: 'R2' }] },
    D2: { id: 'D2', docNo: '105000921', year: '2026', status: 'counted', sloc: 'D000', stockType: 'unrestricted', lines: [{ material: 'R3' }] },
  }
  let rows = [row('R1', 'accessory'), row('R2', 'accessory', { status: 'posted' }), row('R3', 'accessory')]
  const marked = []
  let failing = false
  const counts = {
    countDoc: async () => ({ rows }),
    markPosted: async (user, id, materials) => { marked.push([user.email, id, materials]); if (failing) throw Object.assign(new Error('x'), { code: 'STORAGE_UNAVAILABLE' }); return { posted: materials, skipped: [], already: [] } },
  }
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async () => {} }
  const service = createPiDocService({ counts, repo, roles: { roleOf: async user => (user.role === 'manager' ? 'manager' : 'admin') }, writer: {}, system: 'QS4' })

  await service.list(ANNA, 'c1')
  assert.deepEqual(marked, [], 'only a manager may mark')
  await service.list(MONA, 'c1')
  assert.deepEqual(marked, [['Mona@x', 'c1', ['R1']]], 'only the approved material of the posted document')

  failing = true
  assert.equal((await service.list(MONA, 'c1')).docs.length, 2, 'the documents are shown although the mark failed')

  failing = false
  marked.length = 0
  rows = rows.map(item => (item.material === 'R1' ? { ...item, status: 'posted' } : item))
  await service.list(MONA, 'c1')
  assert.deepEqual(marked, [], 'nothing to mark: no write')
})

test('each document says what "Læg antal på" opens in SAP: blocked serials in MI04 (QS4 and PS4), ZMS_COUNT_SERIAL otherwise', async () => {
  const serialLines = [{ material: 'INT1-0', transaction: 'ZMS_COUNT_SERIAL' }]
  const doc = (id, stockType, lines) => ({ id, docNo: `10500093${id.length}`, year: '2026', status: 'printed', sloc: 'D000', stockType, createdBy: { email: 'mona@x' }, lines })
  // B was printed before 1.7.2: only its transaction says it has serial numbers.
  const stored = { B: doc('B', 'blocked', serialLines), U: doc('U', 'unrestricted', serialLines), Q: doc('Q', 'blocked', [{ material: 'R1', transaction: 'MI04' }]) }
  const countIn = async system => {
    const service = createPiDocService({ counts: { countDoc: async () => ({ rows: [] }) }, repo: { getPiDocs: async () => structuredClone(stored), changePiDocs: async () => {} }, roles: { roleOf: async () => 'admin' }, writer: {}, system })
    return Object.fromEntries((await service.list(ANNA, 'c1')).docs.map(item => [item.id, item.countIn]))
  }
  assert.deepEqual(await countIn('QS4'), { B: { transaction: 'MI04', serials: true }, U: { transaction: 'ZMS_COUNT_SERIAL', serials: true }, Q: { transaction: 'MI04', serials: false } })
  assert.deepEqual(await countIn('PS4'), { B: { transaction: 'MI04', serials: true }, U: { transaction: 'ZMS_COUNT_SERIAL', serials: true }, Q: { transaction: 'MI04', serials: false } })
})

test('a material on several storage locations gets a document for each, also after the first one is posted', async () => {
  const stored = {
    D3: { id: 'D3', docNo: '105000939', year: '2026', status: 'posted', sloc: 'D003', stockType: 'blocked', lines: [{ material: 'R179' }] },
  }
  // countDoc: the material is marked "Bogført i SAP", but only the line of the posted document is posted.
  const rows = [row('R179', 'accessory', { sloc: 'D002', stockType: 'blocked' }), row('R179', 'accessory', { sloc: 'D003', stockType: 'blocked', status: 'posted' })]
  const marked = []
  const counts = { countDoc: async () => ({ rows }), markPosted: async (user, id, materials) => { marked.push(materials); return { posted: [], skipped: [], already: materials } } }
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { const { all, result } = change(structuredClone(stored)); if (all) { for (const key of Object.keys(stored)) delete stored[key]; Object.assign(stored, all) } return result } }
  const writer = { createDocument: async request => ({ docs: [{ docNo: '105000940', materials: request.materials }], missing: [] }) }
  const service = createPiDocService({ counts, repo, roles: { roleOf: async () => 'manager' }, writer, system: 'QS4' })
  await service.list(MONA, 'c1')
  assert.deepEqual(marked, [], 'D003 is marked already, and nothing has posted D002: no write')
  assert.deepEqual((await service.create(MONA, 'c1', { materials: ['R179'], sloc: 'D002', stockType: 'blocked' })).created, ['105000940'])
  await assert.rejects(service.create(MONA, 'c1', { materials: ['R179'], sloc: 'D003', stockType: 'blocked' }), { code: 'PIDOC_NOT_APPROVED' }, 'never a second document for what is posted')
})

test('a stale reservation (crashed app) does not block the material forever', async () => {
  const { service, stored, tick } = setup({ createResult: { docs: [{ docNo: '105000903', materials: ['R1'] }], missing: [] } })
  await service.create(MONA, 'c1', { materials: ['R1'], sloc: 'D000', stockType: 'unrestricted' }).catch(() => {})
  const all = stored()
  all.CPOLD = { id: 'CPOLD', status: 'creating', startedAt: 0, sloc: 'D000', stockType: 'unrestricted', lines: [{ material: 'R2' }] }
  tick(1)
  assert.equal((await service.list(MONA, 'c1')).docs.some(doc => doc.id === 'CPOLD'), false)
})

test('the admin enters the count: serials per material in ZMS_COUNT_SERIAL, quantities in MI04, remembered per material', async () => {
  let stored = {
    D1: { id: 'D1', docNo: '105000910', year: '2026', status: 'printed', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: [{ material: 'INT1-0', transaction: 'ZMS_COUNT_SERIAL' }] },
    D2: { id: 'D2', docNo: '105000911', year: '2026', status: 'printed', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: [{ material: 'R1', transaction: 'MI04' }, { material: 'R2', transaction: 'MI04' }] },
    D3: { id: 'D3', docNo: '105000912', year: '2026', status: 'printed', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: [{ material: 'R5', transaction: 'ZMS_COUNT_SERIAL' }, { material: 'R6', transaction: 'ZMS_COUNT_SERIAL' }] },
  }
  const calls = []
  let failOn = null
  const rows = [row('R1', 'accessory', { docQty: 97 }), row('R2', 'accessory', { docQty: 0 }), row('INT1-0', 'new', { docQty: 2 }), row('R6', 'accessory', { serialManaged: true, docQty: 0, sapToday: 0 })]
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { const { all } = change(structuredClone(stored)); stored = all } }
  const writer = {
    enterSerials: async request => { calls.push(['serials', request]); if (failOn === request.material) throw Object.assign(new Error('x'), { code: 'PIDOC_CHECK_ERRORS' }); return { counted: request.serials.length, serials: request.serials.length, newSerials: 0 } },
    enterCounts: async request => { calls.push(['counts', request]); return { message: 'ok' } },
  }
  const serials = { 'INT1-0': ['S1', 'S2'], R5: ['A1'], R6: [] }
  // Only the list of the day may go into SAP; the serials found in the count may be days old.
  const counts = { countDoc: async () => ({ fetchedAt: Date.now(), rows }), copySerials: async (user, id, { material, forDoc }) => ({ serials: forDoc === true ? serials[material] : ['STALE'] }) }
  const service = createPiDocService({ counts, repo, roles: { roleOf: async user => (user.email === 'anna@x' ? 'admin' : 'manager') }, writer, system: 'QS4' })

  await assert.rejects(service.count(MONA, 'c1', 'D1'), { code: 'PIDOC_FORBIDDEN' }, 'the manager does not count')
  await service.count(ANNA, 'c1', 'D1')
  assert.deepEqual(calls.shift(), ['serials', { docNo: '105000910', year: '2026', material: 'INT1-0', serials: ['S1', 'S2'] }])
  assert.deepEqual([stored.D1.status, stored.D1.countedBy.email, stored.D1.entered['INT1-0'].serials], ['counted', 'anna@x', 2])

  await service.count(ANNA, 'c1', 'D2')
  assert.deepEqual(calls.shift(), ['counts', { docNo: '105000911', year: '2026', entries: [{ material: 'R1', qty: 97 }, { material: 'R2', qty: 0 }] }])

  failOn = 'R5'
  await assert.rejects(service.count(ANNA, 'c1', 'D3'), { code: 'PIDOC_CHECK_ERRORS' })
  assert.equal(stored.D3.status, 'printed')
  failOn = null
  calls.length = 0
  await service.count(ANNA, 'c1', 'D3')
  assert.deepEqual(calls, [['serials', { docNo: '105000912', year: '2026', material: 'R5', serials: ['A1'] }], ['counts', { docNo: '105000912', year: '2026', entries: [{ material: 'R6', qty: 0 }] }]], 'no serials found and SAP has none today = Zero Count in MI04')
  assert.equal(stored.D3.status, 'counted')
})

test('QS4: printed blocked documents send short serials and confirmed zeros to MI04, including legacy lines', async () => {
  const doc = { id: 'D1', docNo: '105000910', year: '2026', status: 'printed', sloc: 'D000', stockType: 'blocked', system: 'QS4',
    createdBy: { email: 'mona@x' }, lines: [{ material: 'R1', transaction: 'ZMS_COUNT_SERIAL' }, { material: 'R2', serialManaged: true, transaction: 'MI04' }] }
  let stored = { D1: doc }
  const rows = doc.lines.map(({ material }) => row(material, 'accessory', { stockType: 'blocked', serialManaged: true, sapToday: 2, docQty: material === 'R1' ? 2 : 0 }))
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (_, id, change) => { stored = change(structuredClone(stored)).all } }
  const counts = {
    countDoc: async () => ({ fetchedAt: Date.now(), rows }),
    copySerials: async (_, id, { material, stockType, forDoc }) => {
      assert.deepEqual([stockType, forDoc], ['blocked', true])
      return { serials: material === 'R1' ? ['0001', '0002'] : [] }
    },
  }
  const calls = []
  const writer = { enterCounts: async request => { calls.push(request) } }
  const service = createPiDocService({ counts, repo, writer, roles: { roleOf: async user => user === MONA ? 'manager' : 'admin' }, system: 'QS4' })
  await assert.rejects(service.count(MONA, 'c1', 'D1'), { code: 'PIDOC_FORBIDDEN' })
  doc.system = 'PS4'
  await assert.rejects(service.count(ANNA, 'c1', 'D1'), { code: 'PIDOC_INVALID' })
  doc.system = 'QS4'
  await assert.rejects(service.count(ANNA, 'c1', 'D1'), { code: 'PIDOC_ZERO_CONFIRM' })
  assert.deepEqual(calls, [])
  await service.count(ANNA, 'c1', 'D1', { confirmZero: ['R2'] })
  assert.deepEqual(calls, [{ docNo: '105000910', year: '2026', entries: [
    { material: 'R1', qty: 2, serials: ['0001', '0002'] }, { material: 'R2', qty: 0, serials: [] },
  ] }])
  assert.equal(stored.D1.status, 'counted')
  assert.equal(stored.D1.entered.R1.serials, 2)
  assert.equal(stored.D1.entered.R2.qty, 0)
})

test('an empty serial list with SAP stock today is never a silent Zero Count: refused before anything goes into SAP, entered when confirmed', async () => {
  const lines = [{ material: 'INT1-0', transaction: 'ZMS_COUNT_SERIAL' }, { material: 'INT2-0', transaction: 'ZMS_COUNT_SERIAL' }, { material: 'INT3-0', transaction: 'ZMS_COUNT_SERIAL' }]
  let stored = { D4: { id: 'D4', docNo: '105000913', year: '2026', status: 'printed', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines } }
  const calls = []
  // INT1-0 has serials; INT2-0 has none although SAP has 5 today (an empty IQ09); INT3-0 has none and SAP has none.
  const rows = [row('INT1-0', 'new', { docQty: 1, sapToday: 1 }), row('INT2-0', 'new', { docQty: 0, sapToday: 5 }), row('INT3-0', 'new', { docQty: 0, sapToday: 0 })]
  const serials = { 'INT1-0': ['S1'], 'INT2-0': [], 'INT3-0': [] }
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all } }
  const writer = {
    enterSerials: async request => { calls.push(['serials', request]); return { counted: request.serials.length, serials: request.serials.length, newSerials: 0 } },
    enterCounts: async request => { calls.push(['counts', request]); return { message: 'ok' } },
  }
  const counts = { countDoc: async () => ({ fetchedAt: Date.now(), rows }), copySerials: async (user, id, { material }) => ({ serials: serials[material] }) }
  const service = createPiDocService({ counts, repo, roles: { roleOf: async () => 'admin' }, writer, system: 'QS4' })

  await assert.rejects(service.count(ANNA, 'c1', 'D4'), error => error.code === 'PIDOC_ZERO_CONFIRM' && /: INT2-0$/.test(error.message))
  for (const confirmZero of [true, 'INT2-0', ['INT3-0']]) {
    await assert.rejects(service.count(ANNA, 'c1', 'D4', { confirmZero }), { code: 'PIDOC_ZERO_CONFIRM' }, 'only a list holding the empty materials confirms')
  }
  assert.deepEqual(calls, [], 'nothing went into SAP, not even the material with serials')
  assert.equal(stored.D4.status, 'printed')

  await service.count(ANNA, 'c1', 'D4', { confirmZero: ['INT2-0'] })
  assert.deepEqual(calls, [['serials', { docNo: '105000913', year: '2026', material: 'INT1-0', serials: ['S1'] }], ['counts', { docNo: '105000913', year: '2026', entries: [{ material: 'INT2-0', qty: 0 }, { material: 'INT3-0', qty: 0 }] }]])
  assert.equal(stored.D4.status, 'counted')

  // Someone fetched again between the dialog and the click: INT4-0 is empty now too, and was never shown.
  calls.length = 0
  stored.D6 = { ...stored.D4, id: 'D6', docNo: '105000915', status: 'printed', entered: undefined, countedBy: undefined, lines: [{ material: 'INT2-0', transaction: 'ZMS_COUNT_SERIAL' }, { material: 'INT4-0', transaction: 'ZMS_COUNT_SERIAL' }] }
  rows.push(row('INT4-0', 'new', { docQty: 0, sapToday: 3 }))
  serials['INT4-0'] = []
  await assert.rejects(service.count(ANNA, 'c1', 'D6', { confirmZero: ['INT2-0'] }), error => error.code === 'PIDOC_ZERO_CONFIRM' && /: INT2-0, INT4-0$/.test(error.message))
  assert.deepEqual(calls, [])
  await service.count(ANNA, 'c1', 'D6', { confirmZero: ['INT4-0', 'INT2-0'] })
  assert.deepEqual(calls, [['counts', { docNo: '105000915', year: '2026', entries: [{ material: 'INT2-0', qty: 0 }, { material: 'INT4-0', qty: 0 }] }]])
})

test('quantities are never entered from day figures that lack an approved material SAP had at approval (an empty export), unless exactly those were confirmed', async () => {
  const doc = (id, docNo, materials) => ({ id, docNo, year: '2026', status: 'printed', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: materials.map(material => ({ material, transaction: 'MI04' })) })
  let stored = { D7: doc('D7', '105000916', ['R1', 'R2', 'R4']), D8: doc('D8', '105000917', ['R2']) }
  const calls = []
  // R1: SAP had 5 at approval, the stored day figures have no line for it (1.6.7 saved an empty export). R2 is in the
  // figures; R4 had no stock at approval either, so 0 today is no surprise.
  const rows = [row('R1', 'accessory', { serialManaged: false, sapAtApproval: 5, sapToday: 0, docQty: 0 }), row('R2', 'accessory', { serialManaged: false, sapAtApproval: 3, sapToday: 3, docQty: 3 }), row('R4', 'accessory', { serialManaged: false, sapAtApproval: 0, sapToday: 0, docQty: 1 })]
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all } }
  const writer = { enterCounts: async request => { calls.push(request); return { message: 'ok' } } }
  const counts = { countDoc: async () => ({ fetchedAt: Date.now(), rows }), copySerials: async () => ({ serials: [] }) }
  const service = createPiDocService({ counts, repo, roles: { roleOf: async () => 'admin' }, writer, system: 'QS4' })

  await assert.rejects(service.count(ANNA, 'c1', 'D7'), error => error.code === 'PIDOC_MISSING_CONFIRM' && /: R1 D000$/.test(error.message))
  for (const confirmMissing of [true, 'R1 D000', ['R2 D000']]) {
    await assert.rejects(service.count(ANNA, 'c1', 'D7', { confirmMissing }), { code: 'PIDOC_MISSING_CONFIRM' }, 'only a list holding the missing materials confirms')
  }
  assert.deepEqual(calls, [], 'nothing went into SAP')
  assert.equal(stored.D7.status, 'printed')

  await service.count(ANNA, 'c1', 'D7', { confirmMissing: ['R1 D000'] })
  assert.deepEqual(calls, [{ docNo: '105000916', year: '2026', entries: [{ material: 'R1', qty: 0 }, { material: 'R2', qty: 3 }, { material: 'R4', qty: 1 }] }])
  assert.equal(stored.D7.status, 'counted')

  // Confirmed already at "Hent dagens SAP-tal" for these very figures (same fetchedAt): not asked again. Figures saved
  // by 1.6.7 (no list) or a list from other figures still ask.
  const fetchedAt = Date.now()
  counts.countDoc = async () => ({ fetchedAt, rows, confirmedMissing: { fetchedAt, materials: ['R1 D000'] } })
  stored.D9 = doc('D9', '105000918', ['R1'])
  calls.length = 0
  await service.count(ANNA, 'c1', 'D9')
  assert.deepEqual(calls, [{ docNo: '105000918', year: '2026', entries: [{ material: 'R1', qty: 0 }] }])
  stored.D10 = doc('D10', '105000919', ['R1'])
  for (const confirmedMissing of [undefined, { fetchedAt: fetchedAt - 1, materials: ['R1 D000'] }, { fetchedAt, materials: ['R2 D000'] }]) {
    counts.countDoc = async () => ({ fetchedAt, rows, ...(confirmedMissing ? { confirmedMissing } : {}) })
    await assert.rejects(service.count(ANNA, 'c1', 'D10'), { code: 'PIDOC_MISSING_CONFIRM' })
  }
  counts.countDoc = async () => ({ fetchedAt: Date.now(), rows })

  // A document whose materials are all in the figures is entered at once.
  calls.length = 0
  await service.count(ANNA, 'c1', 'D8')
  assert.deepEqual(calls, [{ docNo: '105000917', year: '2026', entries: [{ material: 'R2', qty: 3 }] }])
})

test('serial numbers SAP had at approval but not in the figures of the day are asked about too, never a silent Zero Count', async () => {
  let stored = { D11: { id: 'D11', docNo: '105000920', year: '2026', status: 'printed', sloc: 'D002', stockType: 'blocked', createdBy: { email: 'mona@x' }, lines: [{ material: 'R179', serialManaged: true, transaction: 'ZMS_COUNT_SERIAL' }] } }
  const calls = []
  const rows = [row('R179', 'accessory', { sloc: 'D002', stockType: 'blocked', serialManaged: true, sapAtApproval: 3, sapToday: 0, docQty: 0 })]
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all } }
  const writer = { enterCounts: async request => { calls.push(request); return { message: 'ok' } } }
  const service = createPiDocService({ counts: { countDoc: async () => ({ fetchedAt: Date.now(), rows }), copySerials: async () => ({ serials: [] }) }, repo, roles: { roleOf: async () => 'admin' }, writer, system: 'QS4' })
  await assert.rejects(service.count(ANNA, 'c1', 'D11'), error => error.code === 'PIDOC_MISSING_CONFIRM' && /: R179 D002 blocked$/.test(error.message))
  assert.deepEqual(calls, [], 'nothing went into SAP')
  await service.count(ANNA, 'c1', 'D11', { confirmMissing: ['R179 D002 blocked'] })
  assert.deepEqual(calls, [{ docNo: '105000920', year: '2026', entries: [{ material: 'R179', qty: 0, serials: [] }] }])
})

test('the Zero Count check comes after the stale-figures and quantity-line checks', async () => {
  let stored = { D5: { id: 'D5', docNo: '105000914', year: '2026', status: 'printed', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: [{ material: 'INT2-0', transaction: 'ZMS_COUNT_SERIAL' }] } }
  const state = { fetchedAt: null, rows: [row('INT2-0', 'new', { docQty: 0, sapToday: 5 })] }
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all } }
  const counts = { countDoc: async () => state, copySerials: async () => { throw Object.assign(new Error('x'), { code: 'APPROVED_WITH_SERIAL_LINES' }) } }
  const service = createPiDocService({ counts, repo, roles: { roleOf: async () => 'admin' }, writer: {}, system: 'QS4' })
  await assert.rejects(service.count(ANNA, 'c1', 'D5', { confirmZero: ['INT2-0'] }), { code: 'PIDOC_DOC_STALE' })
  state.fetchedAt = Date.now()
  state.rows = [row('INT2-0', 'new', { docQty: null, sapToday: 5, serialLinesAtApproval: true })]
  await assert.rejects(service.count(ANNA, 'c1', 'D5'), { code: 'APPROVED_WITH_SERIAL_LINES' })
})

test('quantities need the SAP numbers of the day', async () => {
  let stored = { D2: { id: 'D2', docNo: '105000911', year: '2026', status: 'printed', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: [{ material: 'R1', transaction: 'MI04' }] } }
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all } }
  const service = createPiDocService({ counts: { countDoc: async () => ({ fetchedAt: Date.now(), rows: [row('R1', 'accessory', { docQty: null })] }) }, repo, roles: { roleOf: async () => 'admin' }, writer: {}, system: 'QS4' })
  await assert.rejects(service.count(ANNA, 'c1', 'D2'), { code: 'PIDOC_NO_QTY' })
})

/** A printed document with two serial materials; `enterSerials` answers what the test sets. */
function serialSetup(enterSerials) {
  let stored = { D6: { id: 'D6', docNo: '105000915', year: '2026', status: 'printed', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: [{ material: 'INT1-0', transaction: 'ZMS_COUNT_SERIAL' }, { material: 'INT2-0', transaction: 'ZMS_COUNT_SERIAL' }] } }
  const calls = []
  const rows = [row('INT1-0', 'new', { docQty: 2, sapToday: 2 }), row('INT2-0', 'new', { docQty: 1, sapToday: 1 })]
  const serials = { 'INT1-0': ['S1', 'S2'], 'INT2-0': ['S3'] }
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all } }
  const writer = {
    enterSerials: async request => { calls.push(['serials', request.material]); return enterSerials(request) },
    enterCounts: async request => { calls.push(['counts', request]); return { message: 'ok' } },
  }
  const counts = { countDoc: async () => ({ fetchedAt: Date.now(), rows }), copySerials: async (user, id, { material }) => ({ serials: serials[material] }) }
  const service = createPiDocService({ counts, repo, roles: { roleOf: async () => 'admin' }, writer, system: 'QS4' })
  return { service, calls, stored: () => stored }
}

test('SAP counting another quantity than the serials sent stops the count; the material is not remembered as entered', async () => {
  const { service, calls, stored } = serialSetup(request => ({ counted: request.serials.length - 1, serials: request.serials.length - 1, newSerials: 0 }))
  await assert.rejects(service.count(ANNA, 'c1', 'D6'), error => error.code === 'PIDOC_NOT_COUNTED' && /INT1-0/.test(error.message) && /\b1\b/.test(error.message) && /\b2 serienumre/.test(error.message))
  assert.deepEqual(calls, [['serials', 'INT1-0']], 'nothing more goes into SAP')
  assert.equal(stored().D6.status, 'printed')
  assert.equal(stored().D6.entered, undefined, 'a retry does not skip it')
})

test('a material SAP has counted already (an earlier "Læg antal på" that was not remembered) is remembered when SAP has the list\'s number', async () => {
  const { service, calls, stored } = serialSetup(request => (request.material === 'INT1-0' ? { counted: 2, serials: 2, newSerials: 0, alreadyCounted: true } : { counted: request.serials.length, serials: request.serials.length, newSerials: 0 }))
  await service.count(ANNA, 'c1', 'D6')
  assert.deepEqual(calls, [['serials', 'INT1-0'], ['serials', 'INT2-0']])
  assert.equal(stored().D6.status, 'counted')
  assert.deepEqual([stored().D6.entered['INT1-0'].qty, stored().D6.entered['INT2-0'].qty], [2, 1])
})

test('a material SAP has counted already with another number stops the count and asks for MI03', async () => {
  const { service, calls, stored } = serialSetup(() => ({ counted: 3, serials: 3, newSerials: 0, alreadyCounted: true }))
  await assert.rejects(service.count(ANNA, 'c1', 'D6'), { code: 'PIDOC_NOT_COUNTED', message: 'PIDOC_NOT_COUNTED: SAP har allerede talt 3 på INT1-0, men listen har 2 serienumre. Tjek dokumentet i SAP (MI03)' })
  assert.deepEqual(calls, [['serials', 'INT1-0']])
  assert.equal(stored().D6.entered, undefined)
})

test('an unknown SAP state is passed on as it is; nothing is marked counted and SAP is not asked again', async () => {
  const unknown = Object.assign(new Error('PIDOC_UNKNOWN: Optælling ved ikke, om SAP har gemt. Tjek dokumentet i SAP (MI03).'), { code: 'PIDOC_UNKNOWN' })
  const { service, calls, stored } = serialSetup(request => { if (request.material === 'INT2-0') throw unknown; return { counted: request.serials.length, serials: request.serials.length, newSerials: 0 } })
  await assert.rejects(service.count(ANNA, 'c1', 'D6'), unknown)
  assert.deepEqual(calls, [['serials', 'INT1-0'], ['serials', 'INT2-0']])
  assert.equal(stored().D6.status, 'printed')
  assert.deepEqual(Object.keys(stored().D6.entered), ['INT1-0'], 'only what SAP confirmed is remembered')
})

/** A document for R1 made Monday 23.11.2026 from the SAP figures of the day; `at(day, hour)` is local time. */
function staleSetup({ fetchedAt, docFetchedAt }) {
  const at = (day, hour) => new Date(2026, 10, day, hour).getTime()
  const state = { clock: at(23, 8), countDoc: { fetchedAt: fetchedAt(at), rows: [row('R1', 'accessory', { docQty: 97 })] } }
  const doc = { id: 'D9', docNo: '105000920', year: '2026', status: 'printed', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x', at: at(23, 8) }, lines: [{ material: 'R1', transaction: 'MI04' }] }
  let stored = { D9: docFetchedAt === undefined ? doc : { ...doc, docFetchedAt: docFetchedAt(at) } }
  const entered = []
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all } }
  const writer = { enterCounts: async request => { entered.push(request); return { message: 'ok' } } }
  const service = createPiDocService({ counts: { countDoc: async () => state.countDoc }, repo, roles: { roleOf: async user => (user.email === 'anna@x' ? 'admin' : 'manager') }, writer, system: 'QS4', now: () => state.clock })
  return { at, state, service, entered, stored: () => stored }
}

test('a new document remembers when the SAP figures of the day it was made from were fetched', async () => {
  const at = (day, hour) => new Date(2026, 10, day, hour).getTime()
  let stored = {}
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all } }
  const writer = { createDocument: async () => ({ docs: [{ docNo: '105000921', materials: ['R1'] }], missing: [] }) }
  const service = createPiDocService({ counts: { countDoc: async () => ({ fetchedAt: at(23, 7), rows: ROWS }) }, repo, roles: { roleOf: async () => 'manager' }, writer, system: 'QS4', now: () => at(23, 8), newReference: () => 'CPREF1' })
  await service.create(MONA, 'c1', { materials: ['R1'], sloc: 'D000', stockType: 'unrestricted' })
  assert.equal(stored['105000921'].docFetchedAt, at(23, 7))
})

test('"Læg antal på" refuses SAP figures of the day from an earlier day', async () => {
  const { at, state, service, entered, stored } = staleSetup({ fetchedAt: at => at(23, 7), docFetchedAt: at => at(23, 7) })
  state.clock = at(25, 9)
  await assert.rejects(service.count(ANNA, 'c1', 'D9'), { code: 'PIDOC_DOC_STALE', message: 'PIDOC_DOC_STALE: Hent dagens SAP-tal igen, før antallet lægges på. Tallene er fra 23.11.2026 07:00.' })
  assert.deepEqual(entered, [], 'nothing goes into SAP')
  assert.equal(stored().D9.status, 'printed')
})

test('"Læg antal på" refuses SAP figures of the day older than the ones the document was made from', async () => {
  const { at, state, service, entered } = staleSetup({ fetchedAt: at => at(25, 7), docFetchedAt: at => at(25, 9) })
  state.clock = at(25, 10)
  await assert.rejects(service.count(ANNA, 'c1', 'D9'), { code: 'PIDOC_DOC_STALE', message: 'PIDOC_DOC_STALE: Hent dagens SAP-tal igen, før antallet lægges på. Tallene er fra 25.11.2026 07:00.' })
  state.countDoc = { ...state.countDoc, fetchedAt: null }
  await assert.rejects(service.count(ANNA, 'c1', 'D9'), { code: 'PIDOC_DOC_STALE' }, 'no SAP figures of the day at all')
  assert.deepEqual(entered, [])
})

test('a document from an older client (no docFetchedAt) is counted when the SAP figures are from today', async () => {
  const { at, state, service, entered, stored } = staleSetup({ fetchedAt: at => at(25, 8) })
  state.clock = at(25, 9)
  await service.count(ANNA, 'c1', 'D9')
  assert.deepEqual(entered, [{ docNo: '105000920', year: '2026', entries: [{ material: 'R1', qty: 97 }] }])
  assert.equal(stored().D9.status, 'counted')
  const other = staleSetup({ fetchedAt: at => at(25, 8) })
  other.state.clock = at(26, 9)
  await assert.rejects(other.service.count(ANNA, 'c1', 'D9'), { code: 'PIDOC_DOC_STALE' }, 'yesterday is still refused')
})

test('the manager posts counted documents; only what MI22 confirms is posted, and the materials become "Bogført i SAP"', async () => {
  let stored = {
    D1: { id: 'D1', docNo: '105000893', year: '2026', status: 'counted', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: [{ material: 'INT1-0' }] },
    D2: { id: 'D2', docNo: '105000894', year: '2026', status: 'counted', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: [{ material: 'R1' }, { material: 'R2' }] },
  }
  const approvals = []
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all } }
  const writer = { postDocuments: async () => ({ posted: ['105000894'], open: ['105000893'], materialDocs: { 105000894: '4905204847' }, differences: [{ docNo: '105000894', material: 'R1', book: 483, counted: 480, diff: -3, amount: 151.59 }, { docNo: '105000893', material: 'INT1-0', book: 1, counted: 1, diff: 0, amount: 0 }] }) }
  const counts = { countDoc: async () => ({ rows: [] }), markPosted: async (user, id, materials) => { approvals.push(materials); return { posted: materials, skipped: [] } } }
  const service = createPiDocService({ counts, repo, roles: { roleOf: async user => (user.email === 'anna@x' ? 'admin' : 'manager') }, writer, system: 'QS4' })
  await assert.rejects(service.post(ANNA, 'c1', ['D2']), { code: 'PIDOC_FORBIDDEN' })
  const result = await service.post(MONA, 'c1', ['D1', 'D2'])
  assert.deepEqual([result.posted, result.open], [['105000894'], ['105000893']])
  assert.deepEqual([stored.D2.status, stored.D2.materialDoc, stored.D2.differences[0].diff, stored.D2.postedBy.email], ['posted', '4905204847', -3, 'mona@x'])
  assert.equal(stored.D1.status, 'counted', 'not confirmed by MI22: stays ready to post')
  assert.deepEqual(approvals, [['R1', 'R2']], 'every material of the posted documents is marked in one write')
  assert.deepEqual(result.marked, { posted: ['R1', 'R2'], skipped: [] })
})

test('posting passes on the documents MI22 did not list as unknown; the confirmed ones are still marked', async () => {
  let stored = {
    D1: { id: 'D1', docNo: '105000893', year: '2026', status: 'counted', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: [{ material: 'INT1-0' }] },
    D2: { id: 'D2', docNo: '105000894', year: '2026', status: 'counted', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: [{ material: 'R1' }] },
  }
  const approvals = []
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all } }
  const writer = { postDocuments: async () => ({ posted: ['105000894'], open: [], unknown: ['105000893'], materialDocs: {}, differences: [] }) }
  const counts = { countDoc: async () => ({ rows: [] }), markPosted: async (user, id, materials) => { approvals.push(materials); return { posted: materials, skipped: [] } } }
  const service = createPiDocService({ counts, repo, roles: { roleOf: async () => 'manager' }, writer, system: 'QS4' })
  const result = await service.post(MONA, 'c1', ['D1', 'D2'])
  assert.deepEqual([result.posted, result.open, result.unknown], [['105000894'], [], ['105000893']])
  assert.deepEqual([stored.D1.status, stored.D2.status], ['counted', 'posted'])
  assert.deepEqual(approvals, [['R1']])
})

test('posting says which materials were marked "Bogført i SAP" and which were not', async () => {
  const counted = (id, docNo, materials) => ({ id, docNo, year: '2026', status: 'counted', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: materials.map(material => ({ material })) })
  const make = markPosted => {
    let stored = { D1: counted('D1', '105000898', ['R1', 'R2']) }
    const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all } }
    const writer = { postDocuments: async request => ({ posted: request.docNos, open: [], materialDocs: {}, differences: [] }) }
    return { service: createPiDocService({ counts: { countDoc: async () => ({ rows: [] }), markPosted }, repo, roles: { roleOf: async () => 'manager' }, writer, system: 'QS4' }), stored: () => stored }
  }
  const partly = make(async () => ({ posted: ['R1'], skipped: ['R2'], serialLines: [] }))
  assert.deepEqual((await partly.service.post(MONA, 'c1', ['D1'])).marked, { posted: ['R1'], skipped: ['R2'] })
  const before = make(async () => ({ posted: ['R1'], skipped: [], serialLines: [], already: ['R2'] }))
  assert.deepEqual((await before.service.post(MONA, 'c1', ['D1'])).marked, { posted: ['R1', 'R2'], skipped: [] }, 'marked by an earlier document: marked, not skipped')

  const failing = make(async () => { throw Object.assign(new Error('x'), { code: 'KV_LOCK_BUSY' }) })
  const result = await failing.service.post(MONA, 'c1', ['D1'])
  assert.deepEqual([result.posted, result.marked], [['105000898'], { posted: [], skipped: ['R1', 'R2'], failed: true }], 'the document is posted, but nothing was marked')
  assert.equal(failing.stored().D1.status, 'posted')

  const nothing = createPiDocService({ counts: { countDoc: async () => ({ rows: [] }), markPosted: async () => assert.fail('nothing was posted') }, repo: { getPiDocs: async () => ({ D1: counted('D1', '105000899', ['R1']) }), changePiDocs: async () => {} }, roles: { roleOf: async () => 'manager' }, writer: { postDocuments: async () => ({ posted: [], open: ['105000899'], materialDocs: {}, differences: [] }) }, system: 'QS4' })
  assert.deepEqual((await nothing.post(MONA, 'c1', ['D1'])).marked, { posted: [], skipped: [] }, 'SAP posted nothing: nothing to mark')
})

test('a document holding a material approved with quantity lines is posted only when a manager confirms it with a reason (corrected in MI05); the others still are', async () => {
  const counted = (id, docNo, material) => ({ id, docNo, year: '2026', status: 'counted', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: [{ material }] })
  let stored = { D1: counted('D1', '105000895', 'INT1-0'), D2: counted('D2', '105000896', 'R1'), D3: counted('D3', '105000897', 'INT2-0') }
  const posted = []
  const marked = []
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all } }
  const writer = { postDocuments: async request => { posted.push(request.docNos); return { posted: request.docNos, open: [], materialDocs: {}, differences: [] } } }
  const rows = [row('INT1-0', 'new', { serialLinesAtApproval: true }), row('INT1-0', 'new', { sloc: 'D004' }), row('R1', 'accessory'), row('INT2-0', 'new', { serialLinesAtApproval: true })]
  const counts = { countDoc: async () => ({ rows }), markPosted: async (user, id, materials) => { marked.push(...materials); return { posted: materials, skipped: [], serialLines: materials.filter(material => material.startsWith('INT')) } } }
  const service = createPiDocService({ counts, repo, roles: { roleOf: async user => (user.email === 'anna@x' ? 'admin' : 'manager') }, writer, system: 'QS4', now: () => 5000 })
  const text = 'Dokumentet kan ikke bogføres, fordi et materiale blev godkendt med tællelinjer med antal. Ret antallet i SAP med MI05. Bagefter kan en manager bogføre dokumentet her med en begrundelse.'
  await assert.rejects(service.post(MONA, 'c1', ['D2', 'D1']), { code: 'PIDOC_SERIAL_LINES', message: `PIDOC_SERIAL_LINES: ${text} Gælder: 105000895` })
  const confirm = { docIds: ['D1'], reason: 'Rettet til 2 i MI05' }
  await assert.rejects(service.post(ANNA, 'c1', ['D2', 'D1'], { confirmSerialLines: confirm }), { code: 'PIDOC_FORBIDDEN' }, 'not a manager')
  for (const reason of ['', '   ', undefined]) {
    await assert.rejects(service.post(MONA, 'c1', ['D2', 'D1'], { confirmSerialLines: { docIds: ['D1'], reason } }), { code: 'PIDOC_INVALID' }, 'a reason is required')
  }
  await assert.rejects(service.post(MONA, 'c1', ['D1', 'D3'], { confirmSerialLines: confirm }), { code: 'PIDOC_SERIAL_LINES', message: `PIDOC_SERIAL_LINES: ${text} Gælder: 105000897` }, 'only the listed documents')
  assert.deepEqual(posted, [], 'MI20 is never started')
  assert.deepEqual([stored.D1.status, stored.D1.serialLinesReason], ['counted', undefined])

  await service.post(MONA, 'c1', ['D2', 'D1'], { confirmSerialLines: confirm })
  assert.deepEqual(posted, [['105000896', '105000895']])
  assert.deepEqual([stored.D1.status, stored.D1.serialLinesConfirmedBy, stored.D1.serialLinesConfirmedAt, stored.D1.serialLinesReason], ['posted', { email: 'mona@x', name: 'Mona', at: 5000 }, 5000, 'Rettet til 2 i MI05'])
  assert.equal(stored.D2.serialLinesReason, undefined, 'logged on the confirmed document only')
  assert.deepEqual(marked.sort(), ['INT1-0', 'R1'], 'its materials are marked "Bogført i SAP"')
  assert.equal(stored.D3.status, 'counted')
})

test('a wrong document is deleted by a manager (created or printed only) and frees its materials', async () => {
  let stored = { D1: { id: 'D1', docNo: '105000903', year: '2026', reference: 'CPREF9', status: 'printed', sloc: 'D000', stockType: 'unrestricted', createdBy: { email: 'mona@x' }, lines: [{ material: 'R1' }] } }
  const calls = []
  const repo = { getPiDocs: async () => structuredClone(stored), changePiDocs: async (team, id, change) => { stored = change(structuredClone(stored)).all } }
  const writer = {
    deleteDocument: async request => { calls.push(request); return { deleted: true, message: 'Physical inventory document 105000903 deleted' } },
    createDocument: async () => ({ docs: [{ docNo: '105000904', materials: ['R1'] }], missing: [] }),
  }
  const service = createPiDocService({ counts: { countDoc: async () => ({ rows: ROWS }) }, repo, roles: { roleOf: async user => (user.email === 'anna@x' ? 'admin' : 'manager') }, writer, system: 'QS4', newReference: () => 'CPNEW1' })
  await assert.rejects(service.remove(ANNA, 'c1', 'D1'), { code: 'PIDOC_FORBIDDEN' })
  await assert.rejects(service.create(MONA, 'c1', { materials: ['R1'], sloc: 'D000', stockType: 'unrestricted' }), { code: 'PIDOC_EXISTS' })
  await service.remove(MONA, 'c1', 'D1')
  assert.deepEqual(calls, [{ docNo: '105000903', year: '2026', reference: 'CPREF9' }])
  assert.deepEqual([stored.D1.status, stored.D1.deletedBy.email], ['deleted', 'mona@x'])
  await service.create(MONA, 'c1', { materials: ['R1'], sloc: 'D000', stockType: 'unrestricted' })
  assert.equal(stored['105000904'].status, 'created', 'the material can get a new document')
})

test('only managers create and print; admins and users cannot', async () => {
  const { service, calls } = setup()
  await assert.rejects(service.create(ANNA, 'c1', { materials: ['R1'], sloc: 'D000', stockType: 'unrestricted' }), { code: 'PIDOC_FORBIDDEN' })
  assert.equal((await service.list(ANNA, 'c1')).canCreate, false)
  await service.create(MONA, 'c1', { materials: ['R1', 'R2'], sloc: 'D000', stockType: 'unrestricted' })
  await assert.rejects(service.print(ANNA, 'c1', '105000900'), { code: 'PIDOC_FORBIDDEN' })
  const printed = await service.print(MONA, 'c1', '105000900')
  assert.deepEqual(calls[1], ['print', { docNo: '105000900', year: '2026', sloc: 'D000' }])
  assert.deepEqual([printed.docs[0].status, printed.docs[0].printedBy.message, printed.docs[0].next], ['printed', 'Print request completed', 'count'])
  assert.equal(printed.docs[0].canNext, false, 'the manager does not count')
  assert.equal((await service.list(ANNA, 'c1')).docs[0].canNext, true, 'the admin counts')
  await assert.rejects(service.print(MONA, 'c1', '105000900'), { code: 'PIDOC_FORBIDDEN' })
})

// ---- Unknown SAP results and the journal on this PC (count.md I6) ----

const fs = require('node:fs')
const path = require('node:path')
const { RESERVATION_MS } = require('./core/piDocs.cjs')

const UNKNOWN_TEXT = 'Optælling ved ikke, om SAP har gemt. Tjek dokumentet i SAP (MI03).'
const sapUnknown = () => Object.assign(new Error(`PIDOC_UNKNOWN: ${UNKNOWN_TEXT}`), { code: 'PIDOC_UNKNOWN', detail: 'no-access-mi22' })
const COUNT_ROWS = [
  row('R1', 'accessory', { serialManaged: false, docQty: 5, sapToday: 5, sapAtApproval: 5 }),
  row('R2', 'accessory', { serialManaged: false, docQty: 2, sapToday: 2, sapAtApproval: 2 }),
  row('INT1-0', 'new', { docQty: 1, sapToday: 1, sapAtApproval: 1 }),
]
const sapDoc = (docNo, status, extra = {}) => ({ id: docNo, docNo, year: '2026', system: 'PS4', reference: `CP${docNo}`, status, sloc: 'D000', stockType: 'unrestricted', kind: 'accessory', transaction: 'MI04', createdBy: { email: 'mona@x', name: 'Mona', at: 1 }, lines: [{ material: 'R1', transaction: 'MI04' }], ...extra })

let journals = 0
/** This PC's journal folder for one test, next to the test (ignored by git as *.local) and removed after it. */
function journalFolder(t) {
  const dir = path.join(__dirname, `.pidoc-service-journal-${process.pid}-${++journals}.local`)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

/**
 * One stored documents file and a writer that answers what the test sets on `sap`. `state.down` makes every write to M:
 * fail (reads still work); `state.failAfterSap` sets it as soon as SAP has answered, like a drive that fails right after.
 */
function flow(t, { docs = {}, rows = ROWS } = {}) {
  const state = { stored: structuredClone(docs), down: false, failAfterSap: false, clock: new Date(2026, 10, 23, 9).getTime(), marked: [], calls: [], writes: [], deleted: new Set(), serials: {}, copied: [] }
  let counter = 0
  const repo = {
    getPiDocs: async () => structuredClone(state.stored),
    changePiDocs: async (team, id, change) => {
      if (state.down) throw Object.assign(new Error('EIO: M: is away'), { code: 'STORAGE_UNAVAILABLE' })
      state.writes.push(id)
      const { all, result } = change(structuredClone(state.stored))
      if (all !== undefined) state.stored = all
      return result
    },
    isDeleted: async (team, id) => state.deleted.has(id),
  }
  const sap = {
    create: async () => ({ docs: [{ docNo: '105000900', materials: ['R1', 'R2'] }], missing: [] }),
    counts: async () => ({ message: 'ok' }),
    serials: async request => ({ counted: request.serials.length, serials: request.serials.length, newSerials: 0 }),
    post: async request => ({ posted: request.docNos, open: [], unknown: [], materialDocs: {}, differences: [] }),
    check: async () => ({ docs: [], counted: [] }),
    status: async () => ({ exists: true, message: '', reference: '', plant: 'D301', sloc: 'D000', counted: 'none', posted: 'none', deleted: 'none', items: [], counts: { read: 'skipped', message: '' } }),
  }
  const answered = async (name, request, answer) => {
    state.calls.push([name, request])
    const result = await answer(request)
    if (state.failAfterSap) state.down = true
    return result
  }
  const writer = {
    createDocument: request => answered('create', request, sap.create),
    printDocument: request => answered('print', request, async () => ({ message: 'ok' })),
    enterCounts: request => answered('counts', request, sap.counts),
    enterSerials: request => answered('serials', request, sap.serials),
    postDocuments: request => answered('post', request, sap.post),
    deleteDocument: request => answered('delete', request, async () => ({ deleted: true, message: 'deleted' })),
    checkDocument: request => answered('check', request, sap.check),
    statusDocument: request => answered('status', request, sap.status),
  }
  const counts = {
    countDoc: async () => ({ fetchedAt: state.clock, rows }),
    copySerials: async (user, id, { material }) => { state.copied.push(material); return { serials: state.serials[material] || [`S-${material}`] } },
    markPosted: async (user, id, materials) => { state.marked.push(...materials); return { posted: materials, skipped: [] } },
  }
  const journalDir = journalFolder(t)
  const roleOf = async user => (user.email === 'anna@x' ? 'admin' : user.email === 'bo@x' ? 'user' : 'manager')
  const service = createPiDocService({ counts, repo, roles: { roleOf }, writer, system: 'PS4', now: () => state.clock, newReference: () => `CPREF${++counter}`, journalDir })
  const journal = () => (fs.existsSync(journalDir) ? fs.readdirSync(journalDir).filter(name => name.endsWith('.json')) : [])
  const heal = () => { state.down = false; state.failAfterSap = false }
  return { state, sap, service, journal, heal }
}

const CREATE = { materials: ['R1', 'R2'], sloc: 'D000', stockType: 'unrestricted' }

test('MI31 that may have created documents after F8 (the MI22 lookup failed) keeps the entry as unknown with its reference', async t => {
  const { state, sap, service } = flow(t)
  sap.create = async () => { throw sapUnknown() }
  await assert.rejects(service.create(MONA, 'c1', CREATE), { code: 'PIDOC_UNKNOWN', message: `PIDOC_UNKNOWN: ${UNKNOWN_TEXT}` })
  const kept = state.stored.CPREF1
  // Stored as 1.6.7 can show it (it knows no 'unknown' status): created without a document number, the unknown step beside it.
  assert.deepEqual([kept.reference, kept.status, kept.docNo, kept.sapUnknown.step, kept.sapUnknown.status, kept.sapUnknown.by.email, kept.sapUnknown.detail], ['CPREF1', 'created', undefined, 'create', 'created', 'mona@x', 'no-access-mi22'])
  assert.deepEqual(kept.lines.map(line => line.material), ['R1', 'R2'])
  state.clock += 2 * RESERVATION_MS
  const [doc] = (await service.list(MONA, 'c1')).docs
  assert.deepEqual([doc.id, doc.status, doc.next, doc.canNext, doc.canDelete, doc.canResolve], ['CPREF1', 'unknown', null, false, false, true], 'never a stale reservation')
  await assert.rejects(service.create(MONA, 'c1', { ...CREATE, materials: ['R1'] }), { code: 'PIDOC_EXISTS' })
  assert.equal((await service.list(ANNA, 'c1')).docs[0].canResolve, false, 'admins do not resolve')
})

test('MI31 saying Created while MI22 lists nothing under the reference is unknown too, never "not created"', async t => {
  const { state, sap, service } = flow(t)
  sap.create = async () => ({ docs: [], missing: ['R1', 'R2'] })
  await assert.rejects(service.create(MONA, 'c1', CREATE), { code: 'PIDOC_UNKNOWN' })
  assert.deepEqual([state.stored.CPREF1.status, state.stored.CPREF1.sapUnknown.step], ['created', 'create'])
})

test('MI04 or MI20 whose result is unknown marks the document unknown; SAP is not asked again until a manager decides', async t => {
  const docs = { 105000901: sapDoc('105000901', 'printed'), 105000902: sapDoc('105000902', 'counted', { lines: [{ material: 'R2' }] }), 105000903: sapDoc('105000903', 'counted', { lines: [{ material: 'INT1-0' }] }) }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  sap.counts = async () => { throw sapUnknown() }
  await assert.rejects(service.count(ANNA, 'c1', '105000901'), { code: 'PIDOC_UNKNOWN' })
  assert.deepEqual([state.stored['105000901'].status, state.stored['105000901'].sapUnknown.step, state.stored['105000901'].sapUnknown.by.email], ['printed', 'count', 'anna@x'])
  assert.deepEqual(state.stored['105000901'].sapUnknown.materials, [{ material: 'R1', qty: 5 }], 'the MI04 batch sent')
  sap.post = async () => { throw sapUnknown() }
  await assert.rejects(service.post(MONA, 'c1', ['105000902']), { code: 'PIDOC_UNKNOWN' })
  assert.deepEqual([state.stored['105000902'].status, state.stored['105000902'].sapUnknown.step], ['counted', 'post'])
  // Not listed by MI22 at all after MI20: posted or not is unknown too.
  sap.post = async request => ({ posted: [], open: [], unknown: request.docNos, materialDocs: {}, differences: [] })
  assert.deepEqual((await service.post(MONA, 'c1', ['105000903'])).unknown, ['105000903'])
  assert.deepEqual([state.stored['105000903'].status, state.stored['105000903'].sapUnknown.step], ['counted', 'post'])
  state.calls.length = 0
  await assert.rejects(service.count(ANNA, 'c1', '105000901'), { code: 'PIDOC_FORBIDDEN' })
  await assert.rejects(service.post(MONA, 'c1', ['105000902']), { code: 'PIDOC_FORBIDDEN' })
  await assert.rejects(service.remove(MONA, 'c1', '105000901'), { code: 'PIDOC_FORBIDDEN' })
  assert.deepEqual(state.calls, [])
  assert.deepEqual((await service.list(MONA, 'c1')).docs.map(doc => doc.status), ['unknown', 'unknown', 'unknown'])
  assert.deepEqual(state.marked, [], 'nothing is marked "Bogført i SAP" on a guess')
})

test('a normal create, print, count and post still work and leave nothing in the journal', async t => {
  const { state, service, journal } = flow(t, { rows: COUNT_ROWS })
  await service.create(MONA, 'c1', CREATE)
  await service.print(MONA, 'c1', '105000900')
  await service.count(ANNA, 'c1', '105000900')
  assert.deepEqual(state.calls.at(-1), ['counts', { docNo: '105000900', year: '2026', entries: [{ material: 'R1', qty: 5 }, { material: 'R2', qty: 2 }] }])
  const result = await service.post(MONA, 'c1', ['105000900'])
  assert.deepEqual([result.posted, state.stored['105000900'].status, state.marked], [['105000900'], 'posted', ['R1', 'R2']])
  assert.deepEqual(journal(), [])
})

test('what SAP did while M: fails is kept on this PC and written to M: on the next look at the documents', async t => {
  const { state, service, journal, heal } = flow(t, { rows: COUNT_ROWS })
  state.failAfterSap = true
  await assert.rejects(service.create(MONA, 'c1', CREATE), error => error.code === 'PIDOC_SAVE_FAILED' && /105000900/.test(error.message))
  assert.equal(state.stored.CPREF1.status, 'creating', 'M: still has the reservation only')
  assert.equal(journal().length, 1)
  // M: still away: the journal is kept.
  await service.list(MONA, 'c1')
  assert.equal(journal().length, 1)
  heal()
  await service.list(MONA, 'c1')
  assert.deepEqual([state.stored.CPREF1, state.stored['105000900'].status, state.stored['105000900'].reference], [undefined, 'created', 'CPREF1'])
  assert.deepEqual(journal(), [])

  for (const [step, run, status] of [
    ['print', () => service.print(MONA, 'c1', '105000900'), 'printed'],
    ['count', () => service.count(ANNA, 'c1', '105000900'), 'counted'],
    ['post', () => service.post(MONA, 'c1', ['105000900']), 'posted'],
  ]) {
    state.failAfterSap = true
    await assert.rejects(run(), { code: 'PIDOC_SAVE_FAILED' }, step)
    assert.notEqual(state.stored['105000900'].status, status, step)
    heal()
    const [doc] = (await service.list(MONA, 'c1')).docs
    assert.equal(doc.status, status, step)
    assert.deepEqual(journal(), [], step)
  }
  assert.deepEqual(Object.keys(state.stored['105000900'].entered).sort(), ['R1', 'R2'])
  assert.equal(state.stored['105000900'].postedBy.email, 'mona@x')
})

test('an unknown create is never lost to a failing drive: the journal brings it to M: after the reservation went stale', async t => {
  const { state, sap, service, journal, heal } = flow(t)
  sap.create = async () => { state.down = true; throw sapUnknown() }
  await assert.rejects(service.create(MONA, 'c1', CREATE), { code: 'PIDOC_UNKNOWN' })
  assert.equal(state.stored.CPREF1.status, 'creating')
  state.clock += 2 * RESERVATION_MS
  heal()
  const [doc] = (await service.list(MONA, 'c1')).docs
  assert.deepEqual([doc.id, doc.status], ['CPREF1', 'unknown'])
  assert.deepEqual(journal(), [])
  await assert.rejects(service.create(MONA, 'c1', CREATE), { code: 'PIDOC_EXISTS' })
})

test('a manager resolves an unknown create: created in SAP with its number, or not in SAP (released); a reason is needed and logged', async t => {
  const { state, sap, service } = flow(t)
  sap.create = async () => { throw sapUnknown() }
  await assert.rejects(service.create(MONA, 'c1', CREATE), { code: 'PIDOC_UNKNOWN' })
  await assert.rejects(service.resolve(ANNA, 'c1', 'CPREF1', { outcome: 'saved', docNo: '105000900', reason: 'Fundet i MI22' }), { code: 'PIDOC_FORBIDDEN' })
  for (const reason of ['', '   ', undefined]) await assert.rejects(service.resolve(MONA, 'c1', 'CPREF1', { outcome: 'saved', docNo: '105000900', reason }), { code: 'PIDOC_INVALID' }, 'a reason is required')
  for (const docNo of [undefined, '', '12345', '10500090A', '10500090012']) await assert.rejects(service.resolve(MONA, 'c1', 'CPREF1', { outcome: 'saved', docNo, reason: 'Fundet' }), { code: 'PIDOC_INVALID' }, String(docNo))
  await assert.rejects(service.resolve(MONA, 'c1', 'CPREF1', { outcome: 'maybe', reason: 'Fundet' }), { code: 'PIDOC_INVALID' })
  assert.equal(state.stored.CPREF1.sapUnknown.step, 'create', 'nothing changed')

  state.clock += 1000
  const result = await service.resolve(MONA, 'c1', 'CPREF1', { outcome: 'saved', docNo: ' 105000900 ', reason: 'Fundet i MI22 på referencen' })
  const doc = state.stored['105000900']
  assert.equal(state.stored.CPREF1, undefined)
  assert.deepEqual([doc.id, doc.docNo, doc.year, doc.reference, doc.status, doc.sapUnknown], ['105000900', '105000900', '2026', 'CPREF1', 'created', undefined])
  assert.deepEqual(doc.sapResolutions.map(item => [item.step, item.outcome, item.docNo, item.reason, item.resolvedBy.email, item.resolvedBy.at, item.by.email]), [['create', 'saved', '105000900', 'Fundet i MI22 på referencen', 'mona@x', state.clock, 'mona@x']])
  assert.deepEqual([result.docs[0].status, result.docs[0].next], ['created', 'print'])
  assert.deepEqual(state.calls.map(call => call[0]), ['create'], 'SAP is not touched')
  await assert.rejects(service.resolve(MONA, 'c1', '105000900', { outcome: 'missing', reason: 'igen' }), { code: 'PIDOC_FORBIDDEN' }, 'resolved once')

  const other = flow(t)
  other.sap.create = async () => { throw sapUnknown() }
  await assert.rejects(other.service.create(MONA, 'c1', CREATE), { code: 'PIDOC_UNKNOWN' })
  await other.service.resolve(MONA, 'c1', 'CPREF1', { outcome: 'missing', reason: 'MI22 har intet på referencen' })
  const released = other.state.stored.CPREF1
  assert.deepEqual([released.status, released.sapUnknown, released.sapResolutions[0].outcome, released.sapResolutions[0].reason], ['deleted', undefined, 'missing', 'MI22 har intet på referencen'])
  other.sap.create = async () => ({ docs: [{ docNo: '105000905', materials: ['R1'] }], missing: [] })
  await other.service.create(MONA, 'c1', { ...CREATE, materials: ['R1'] })
  assert.equal(other.state.stored['105000905'].status, 'created', 'the materials are free again')
})

test('an unknown count or posting is resolved by a manager to counted or posted (its own number) or back to the step before', async t => {
  const docs = { 105000901: sapDoc('105000901', 'printed'), 105000902: sapDoc('105000902', 'counted', { lines: [{ material: 'R2' }] }), 105000904: sapDoc('105000904', 'printed', { lines: [{ material: 'R2' }] }) }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  sap.counts = async () => { throw sapUnknown() }
  sap.post = async () => { throw sapUnknown() }
  await assert.rejects(service.count(ANNA, 'c1', '105000901'), { code: 'PIDOC_UNKNOWN' })
  await assert.rejects(service.count(ANNA, 'c1', '105000904'), { code: 'PIDOC_UNKNOWN' })
  await assert.rejects(service.post(MONA, 'c1', ['105000902']), { code: 'PIDOC_UNKNOWN' })

  await assert.rejects(service.resolve(MONA, 'c1', '105000902', { outcome: 'saved', docNo: '105000901', reason: 'MI22 viser bogført' }), { code: 'PIDOC_INVALID' }, 'the number of this document')
  await service.resolve(MONA, 'c1', '105000902', { outcome: 'saved', docNo: '105000902', reason: 'MI22 viser bogført' })
  const posted = state.stored['105000902']
  assert.deepEqual([posted.status, posted.postedBy.email, posted.sapUnknown, posted.sapResolutions[0].step, posted.sapResolutions[0].outcome], ['posted', 'mona@x', undefined, 'post', 'saved'])
  assert.deepEqual(state.marked, ['R2'], 'its materials are marked "Bogført i SAP" like a posting')

  await service.resolve(MONA, 'c1', '105000904', { outcome: 'saved', docNo: '105000904', reason: 'MI03 viser antallet' })
  assert.deepEqual([state.stored['105000904'].status, state.stored['105000904'].countedBy.email], ['counted', 'anna@x'])

  await service.resolve(MONA, 'c1', '105000901', { outcome: 'missing', reason: 'MI03 viser intet antal' })
  assert.deepEqual([state.stored['105000901'].status, state.stored['105000901'].sapUnknown, state.stored['105000901'].sapResolutions[0].outcome], ['printed', undefined, 'missing'])
  sap.counts = async () => ({ message: 'ok' })
  await service.count(ANNA, 'c1', '105000901')
  assert.equal(state.stored['105000901'].status, 'counted', 'the admin can enter it again')
})
test('a SAP result in the journal is not lost when the document was marked unknown meanwhile; the mark goes and the journal is logged', async t => {
  const { state, service, journal, heal } = flow(t, { docs: { 105000901: sapDoc('105000901', 'printed') }, rows: COUNT_ROWS })
  state.failAfterSap = true
  await assert.rejects(service.count(ANNA, 'c1', '105000901'), { code: 'PIDOC_SAVE_FAILED' })
  heal()
  // Meanwhile the same document was marked unknown on M: (another attempt, another PC).
  state.stored['105000901'].sapUnknown = { step: 'count', status: 'printed', by: { email: 'bo@x', name: 'Bo', at: 1 }, detail: 'verify-failed' }
  await service.list(MONA, 'c1')
  const doc = state.stored['105000901']
  assert.deepEqual([doc.status, doc.sapUnknown, doc.countedBy.email], ['counted', undefined, 'anna@x'])
  assert.deepEqual(doc.sapResolutions.map(item => [item.step, item.outcome, item.reason, item.resolvedBy.email, item.by.email]), [['count', 'saved', 'løst af journalen', 'anna@x', 'bo@x']])
  assert.deepEqual(journal(), [])
})

test('looking at any count\'s documents writes every journalled count of the team to M:, never a deleted count or another team\'s', async t => {
  const { state, service, journal, heal } = flow(t)
  state.failAfterSap = true
  await assert.rejects(service.create(MONA, 'c1', CREATE), { code: 'PIDOC_SAVE_FAILED' })
  heal()
  state.writes.length = 0
  await service.list({ ...MONA, team: 'TRR' }, 'c2')
  state.deleted.add('c1')
  await service.list(MONA, 'c2')
  assert.deepEqual([state.writes, journal().length], [[], 1], 'kept for its own team, and while its count is deleted')
  state.deleted.delete('c1')
  await service.list(MONA, 'c2')
  assert.deepEqual(state.writes, ['c1'])
  assert.equal(state.stored['105000900'].status, 'created')
  assert.deepEqual(journal(), [])
  state.writes.length = 0
  await service.list(MONA, 'c2')
  assert.deepEqual(state.writes, [], 'an empty journal writes nothing')
})
test('a journalled delete does not settle an unknown count as saved: the mark stays and is logged as superseded', async t => {
  const { state, service, journal, heal } = flow(t, { docs: { 105000901: sapDoc('105000901', 'printed') }, rows: COUNT_ROWS })
  state.failAfterSap = true
  await assert.rejects(service.remove(MONA, 'c1', '105000901'), { code: 'PIDOC_SAVE_FAILED' })
  heal()
  const mark = { step: 'count', status: 'printed', by: { email: 'anna@x', name: 'Anna', at: 1 }, detail: 'verify-failed' }
  state.stored['105000901'].sapUnknown = mark
  const [doc] = (await service.list(MONA, 'c1')).docs
  const stored = state.stored['105000901']
  assert.deepEqual([doc.status, stored.status, stored.sapUnknown], ['deleted', 'deleted', mark])
  assert.deepEqual(stored.sapResolutions.map(item => [item.step, item.outcome, item.status, item.resolvedBy.email]), [['count', 'superseded', 'deleted', 'mona@x']])
  assert.deepEqual(journal(), [])
})
test('an unknown serial material resolved as saved is entered; the document stays printed until every line is, and only the rest is sent next', async t => {
  const materials = ['INT1-0', 'INT2-0', 'INT3-0']
  const lines = materials.map(material => ({ material, transaction: 'ZMS_COUNT_SERIAL' }))
  const rows = materials.map(material => row(material, 'new', { docQty: 1, sapToday: 1, sapAtApproval: 1 }))
  const { state, sap, service } = flow(t, { docs: { 105000901: sapDoc('105000901', 'printed', { kind: 'new', transaction: 'ZMS_COUNT_SERIAL', lines }) }, rows })
  sap.serials = async request => { if (request.material === 'INT2-0') throw sapUnknown(); return { counted: 1, serials: 1, newSerials: 0 } }
  await assert.rejects(service.count(ANNA, 'c1', '105000901'), { code: 'PIDOC_UNKNOWN' })
  assert.deepEqual(state.calls.map(call => call[1].material), ['INT1-0', 'INT2-0'], 'INT3-0 is never sent')
  assert.deepEqual(state.stored['105000901'].sapUnknown.materials, [{ material: 'INT2-0', qty: 1 }])

  await service.resolve(MONA, 'c1', '105000901', { outcome: 'saved', docNo: '105000901', reason: 'MI03 viser INT2-0 talt' })
  const resolved = state.stored['105000901']
  assert.deepEqual([resolved.status, resolved.sapUnknown, Object.keys(resolved.entered), resolved.countedBy], ['printed', undefined, ['INT1-0', 'INT2-0'], undefined])
  const [doc] = (await service.list(ANNA, 'c1')).docs
  assert.deepEqual([doc.status, doc.next, doc.canNext], ['printed', 'count', true], 'the admin carries on, nothing to post yet')

  sap.serials = async () => ({ counted: 1, serials: 1, newSerials: 0 })
  state.calls.length = 0
  await service.count(ANNA, 'c1', '105000901')
  assert.deepEqual(state.calls.map(call => call[1].material), ['INT3-0'])
  assert.deepEqual([state.stored['105000901'].status, Object.keys(state.stored['105000901'].entered)], ['counted', materials])
})

test('an unknown count resolved as not entered goes back to printed without entering anything', async t => {
  const { state, sap, service } = flow(t, { docs: { 105000901: sapDoc('105000901', 'printed', { lines: [{ material: 'R1', transaction: 'MI04' }, { material: 'R2', transaction: 'MI04' }] }) }, rows: COUNT_ROWS })
  sap.counts = async () => { throw sapUnknown() }
  await assert.rejects(service.count(ANNA, 'c1', '105000901'), { code: 'PIDOC_UNKNOWN' })
  assert.deepEqual(state.stored['105000901'].sapUnknown.materials, [{ material: 'R1', qty: 5 }, { material: 'R2', qty: 2 }])
  await service.resolve(MONA, 'c1', '105000901', { outcome: 'missing', reason: 'MI03 viser intet antal' })
  assert.deepEqual([state.stored['105000901'].status, state.stored['105000901'].entered], ['printed', undefined])
})
// ---- "Tjek i SAP": a proposal for the manager's decision; SAP is only read and nothing is saved ----

const STAMP = 'Tjek i SAP 23.11.2026 09:00: '
const mark = (step, status, extra = {}) => ({ step, status, by: { email: 'anna@x', name: 'Anna', at: 1 }, detail: 'verify-failed', ...extra })
const ACTIVE = 'Doc. Active'
const POSTED = ''
const DELETED = 'Doc. Deleted'
/** A document as MI22 lists it: posted shows no status at all (mi22-posted.txt). */
const listed = (docNo, materials, status) => ({ docNo, materials, active: /active/i.test(status), posted: !status, status })
/** The texts a manager reads: they start with the time of the check and join no sentences with a dash. */
function readable(result, ...lists) {
  assert.ok(result.reason.startsWith(STAMP), result.reason)
  for (const list of lists) assert.match(result.reason, new RegExp(list), result.reason)
  for (const text of [result.reason, result.summary]) {
    assert.equal(typeof text, 'string')
    assert.ok(text.length > 0 && text.length <= 300, text)
    assert.doesNotMatch(text, / [–—-] /, text)
  }
}

test('"Tjek i SAP" for an unknown create: one document on the reference is saved with its number, none is missing, several are left to the manager', async t => {
  const { state, sap, service } = flow(t)
  sap.create = async () => { throw sapUnknown() }
  await assert.rejects(service.create(MONA, 'c1', CREATE), { code: 'PIDOC_UNKNOWN' })
  state.calls.length = 0
  const before = structuredClone(state.stored)
  const writes = state.writes.length

  sap.check = async () => ({ docs: [listed('105000900', ['R1', 'R2'], ACTIVE)], counted: [] })
  const saved = await service.check(MONA, 'c1', 'CPREF1')
  assert.deepEqual([saved.outcome, saved.docNo], ['saved', '105000900'])
  readable(saved, 'MI22', '105000900')
  assert.equal(saved.summary, 'SAP har oprettet dokument 105000900.', 'every material is in the document')
  assert.deepEqual(state.calls, [['check', { reference: 'CPREF1', docNo: null, year: '2026' }]], 'MI22 by the reference only')
  // SAP left a material out of the document: still the proposal, but the manager is told which one is missing.
  sap.check = async () => ({ docs: [listed('105000900', ['r1'], ACTIVE)], counted: [] })
  const partial = await service.check(MONA, 'c1', 'CPREF1')
  assert.deepEqual([partial.outcome, partial.docNo], ['saved', '105000900'])
  readable(partial, 'MI22', '105000900')
  assert.equal(partial.summary, 'SAP har oprettet dokument 105000900, men R2 er ikke med i dokumentet.')
  sap.check = async () => ({ docs: [listed('105000900', ['R1', 'R2'], POSTED)], counted: [] })
  assert.deepEqual(Object.values(await service.check(MONA, 'c1', 'CPREF1')).slice(0, 2), ['saved', '105000900'], 'created and posted since')

  // One document with another status (deleted in MI02): SAP made it, but it holds nothing; the manager decides.
  sap.check = async () => ({ docs: [listed('105000900', ['R1', 'R2'], DELETED)], counted: [] })
  const deleted = await service.check(MONA, 'c1', 'CPREF1')
  assert.deepEqual([deleted.outcome, deleted.docNo], [null, null])
  readable(deleted, 'MI22', '105000900', DELETED)
  assert.match(deleted.summary, /Doc\. Deleted/)

  sap.check = async () => ({ docs: [], counted: [], messages: { mi22: 'S: No data selected', mi20: '' } })
  const missing = await service.check(MONA, 'c1', 'CPREF1')
  assert.deepEqual([missing.outcome, missing.docNo], ['missing', null])
  readable(missing, 'MI22', 'CPREF1', 'No data selected')
  // MI31 may still be open (or SAP still creating): nothing listed yet is not the last word.
  assert.equal(missing.summary, 'SAP har ikke oprettet noget dokument. Er MI31-vinduet stadig åbent, så luk det og tjek igen.')

  sap.check = async () => ({ docs: [listed('105000900', ['R1'], ACTIVE), listed('105000901', ['R2'], ACTIVE)], counted: [] })
  const several = await service.check(MONA, 'c1', 'CPREF1')
  assert.deepEqual([several.outcome, several.docNo], [null, null], 'the app never picks one of them')
  readable(several, 'MI22', '105000900', '105000901')
  assert.match(several.summary, /105000900/)
  assert.match(several.summary, /105000901/)

  assert.deepEqual(state.stored, before, 'nothing is saved')
  assert.equal(state.writes.length, writes)
})

test('"Tjek i SAP" for an unknown count: MI20 decides by the materials sent; a posted document is saved, a deleted one is left to the manager', async t => {
  const sent = [{ material: 'R1', qty: 5 }, { material: 'R2', qty: 2 }]
  const lines = [{ material: 'R1' }, { material: 'R2' }, { material: 'R3' }]
  const docs = {
    105000901: sapDoc('105000901', 'printed', { lines, sapUnknown: mark('count', 'printed', { materials: sent }) }),
    105000905: sapDoc('105000905', 'printed', { lines: [], sapUnknown: mark('count', 'printed', { materials: [] }) }),
  }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  const before = structuredClone(state.stored)
  const all = ['R1', 'R2', 'R3']
  const cases = [
    [{ docs: [listed('105000901', all, ACTIVE)], counted: ['R1', 'R2'] }, 'saved'],
    [{ docs: [listed('105000901', all, POSTED)], counted: [] }, 'saved'],
    [{ docs: [listed('105000901', all, DELETED)], counted: [] }, null],
    [{ docs: [listed('105000901', all, ACTIVE)], counted: [] }, 'missing'],
    [{ docs: [listed('105000901', all, ACTIVE)], counted: ['R3'] }, 'missing'],
    [{ docs: [listed('105000901', all, ACTIVE)], counted: ['R1'] }, null],
  ]
  for (const [answer, outcome] of cases) {
    sap.check = async () => answer
    const result = await service.check(MONA, 'c1', '105000901')
    assert.deepEqual([result.outcome, result.docNo], [outcome, '105000901'], JSON.stringify(answer))
    readable(result, 'MI22', 'MI20')
    if (answer.docs[0].status === DELETED) assert.match(`${result.reason} ${result.summary}`, /Doc\. Deleted[^]*Doc\. Deleted/, 'the status in reason and summary')
  }
  assert.deepEqual(state.calls[0], ['check', { reference: 'CP105000901', docNo: '105000901', year: '2026' }])
  // Nothing known as sent: "every one of them counted" says nothing.
  sap.check = async () => ({ docs: [listed('105000905', ['R1'], ACTIVE)], counted: ['R1'] })
  const unknownSent = await service.check(MONA, 'c1', '105000905')
  assert.deepEqual([unknownSent.outcome, unknownSent.docNo], [null, '105000905'])
  readable(unknownSent, 'MI22', 'MI20')
  assert.deepEqual(state.stored, before, 'still unknown: the manager decides')
})

test('"Tjek i SAP" for an unknown posting: posted (no status) in MI22 is saved, active is missing, another status or not listed is left to the manager', async t => {
  const docs = { 105000902: sapDoc('105000902', 'counted', { sapUnknown: mark('post', 'counted') }) }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  const cases = [
    [{ docs: [listed('105000902', ['R1'], POSTED)], counted: [] }, 'saved'],
    [{ docs: [listed('105000902', ['R1'], ACTIVE)], counted: ['R1'] }, 'missing'],
    [{ docs: [listed('105000902', ['R1'], DELETED)], counted: [] }, null],
    [{ docs: [], counted: [] }, null],
    [{ docs: [listed('105000903', ['R1'], POSTED)], counted: [] }, null],
  ]
  for (const [answer, outcome] of cases) {
    sap.check = async () => answer
    const result = await service.check(MONA, 'c1', '105000902')
    assert.deepEqual([result.outcome, result.docNo], [outcome, '105000902'], JSON.stringify(answer))
    readable(result, 'MI22', '105000902')
    if (answer.docs[0]?.status === DELETED) {
      assert.match(result.reason, /Doc\. Deleted/)
      assert.match(result.summary, /Doc\. Deleted/)
    }
  }
  assert.equal(state.stored['105000902'].sapUnknown.step, 'post')
  assert.deepEqual(state.marked, [], 'nothing is marked "Bogført i SAP"')
})

test('"Tjek i SAP" needs the right to resolve: a manager and a document waiting for a decision; SAP is not asked otherwise', async t => {
  const docs = { 105000901: sapDoc('105000901', 'printed', { sapUnknown: mark('count', 'printed', { materials: [{ material: 'R1', qty: 5 }] }) }), 105000902: sapDoc('105000902', 'counted') }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  await assert.rejects(service.check(ANNA, 'c1', '105000901'), { code: 'PIDOC_FORBIDDEN', message: /Kun managers/ })
  await assert.rejects(service.check(MONA, 'c1', '105000902'), { code: 'PIDOC_FORBIDDEN', message: /venter ikke på en afklaring/ })
  await assert.rejects(service.check(MONA, 'c1', '105000999'), { code: 'PIDOC_FORBIDDEN' })
  assert.deepEqual(state.calls, [])
  sap.check = async () => { throw Object.assign(new Error('SAP_NOT_READY: SAP er ikke klar'), { code: 'SAP_NOT_READY', sapState: 'not-logged-in' }) }
  await assert.rejects(service.check(MONA, 'c1', '105000901'), { code: 'SAP_NOT_READY' })
  assert.equal(state.stored['105000901'].sapUnknown.step, 'count')
})

// ---- "Tjek i SAP" for every document: SAP's status beside Optælling's (plans/sap-dokumentstatus-1.7.2-plan.md) ----

const BO = { email: 'bo@x', fullName: 'Bo', role: 'user', team: 'TCD' }
/** An item of statusDocument's answer; quantities and serial numbers are null unless MI05 read them. */
const sapItem = (material, extra = {}) => ({ item: 1, material, stockType: 'unrestricted', deleted: false, counted: null, zeroCount: false, serialCount: null, serials: null, ...extra })
const sapAnswer = (extra = {}) => ({ exists: true, message: '', reference: 'CP105000901', plant: 'D301', sloc: 'D000', counted: 'none', posted: 'none', deleted: 'none', items: [sapItem('R1')], counts: { read: 'skipped', message: '' }, ...extra })
/** statusDocument's answer for a document MI03 does not have (QS4 says so after MI02 deleted an uncounted document). */
const sapMissing = ({ docNo, year }) => ({ exists: false, message: `E: Document ${docNo} does not exist in calendar year ${year}`, reference: '', plant: '', sloc: '', counted: 'none', posted: 'none', deleted: 'none', items: [], counts: { read: 'skipped', message: '' } })
/** The sentences shown: plain Danish, never joined with a dash. */
function sentences(result) {
  for (const text of [...result.differences, ...result.notes]) {
    assert.equal(typeof text, 'string')
    assert.doesNotMatch(text, / [–—-] /, text)
  }
  return result.differences
}

test('Tjek i SAP: everyone in the count may look; SAP deleted a printed document; only a manager may take it over; nothing is saved', async t => {
  const docs = { 105000901: sapDoc('105000901', 'printed') }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  const before = structuredClone(state.stored)
  sap.status = async () => sapAnswer({ deleted: 'all', items: [sapItem('R1', { deleted: true })] })
  for (const [user, canApply] of [[BO, false], [ANNA, false], [MONA, true]]) {
    const result = await service.status(user, 'c1', '105000901')
    assert.deepEqual([result.docNo, result.year, result.app, result.sap, result.proposal, result.canApply], ['105000901', '2026', 'printed', 'deleted', 'deleted', canApply], user.email)
    assert.deepEqual(sentences(result), ['SAP: slettet. Optælling: printet.'])
    assert.equal(result.checkedAt, state.clock)
  }
  assert.deepEqual(state.calls[0], ['status', { docNo: '105000901', year: '2026', counts: true }])
  assert.deepEqual(state.stored, before, 'nothing is saved')
  assert.deepEqual(state.writes, [])
})

test('Tjek i SAP: counted in SAP but printed in Optælling proposes SAP\'s quantities; quantities SAP would not show propose nothing', async t => {
  const docs = { 105000901: sapDoc('105000901', 'printed', { lines: [{ material: 'R1', transaction: 'MI04' }, { material: 'R2', transaction: 'MI04' }] }) }
  const { sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  sap.status = async () => sapAnswer({ counted: 'all', items: [sapItem('R1', { counted: 5 }), sapItem('R2', { item: 2, counted: 0, zeroCount: true })], counts: { read: 'read', message: '' } })
  const counted = await service.status(MONA, 'c1', '105000901')
  assert.deepEqual([counted.sap, counted.proposal, counted.canApply], ['counted', 'counted', true])
  assert.deepEqual(sentences(counted), ['SAP: talt. Optælling: printet.'])
  assert.deepEqual(counted.items.map(item => [item.material, item.counted, item.zeroCount]), [['R1', 5, false], ['R2', 0, true]])
  const locked = 'E: User D00K418 blocks physical inventory document 105000901 2026'
  sap.status = async () => sapAnswer({ counted: 'all', items: [sapItem('R1'), sapItem('R2', { item: 2 })], counts: { read: 'locked', message: locked } })
  const unread = await service.status(MONA, 'c1', '105000901')
  assert.deepEqual([unread.sap, unread.proposal, unread.canApply], ['counted', null, false])
  assert.deepEqual(unread.notes, [`Antal og serienumre kunne ikke læses i SAP: ${locked}`])
})

test('Tjek i SAP: posted in SAP but counted in Optælling proposes posted; differences backwards are only shown', async t => {
  const docs = { 105000901: sapDoc('105000901', 'counted', { entered: { R1: { qty: 5 } } }), 105000902: sapDoc('105000902', 'posted', { reference: 'CP105000902' }), 105000903: sapDoc('105000903', 'deleted', { reference: 'CP105000903' }) }
  const { sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  sap.status = async () => sapAnswer({ counted: 'all', posted: 'all' })
  const posted = await service.status(MONA, 'c1', '105000901')
  assert.deepEqual([posted.sap, posted.proposal], ['posted', 'posted'])
  assert.deepEqual(sentences(posted), ['SAP: bogført. Optælling: talt.'])
  sap.status = async () => sapAnswer({ reference: 'CP105000902', counted: 'all', items: [sapItem('R1', { counted: 5 })], counts: { read: 'read', message: '' } })
  const notPosted = await service.status(MONA, 'c1', '105000902')
  assert.deepEqual([notPosted.sap, notPosted.proposal, notPosted.canApply], ['counted', null, false])
  assert.deepEqual(sentences(notPosted), ['SAP: talt, ikke bogført. Optælling: bogført.'])
  sap.status = async () => sapAnswer()
  assert.deepEqual(sentences(await service.status(MONA, 'c1', '105000901')), ['SAP: ikke talt. Optælling: talt.'])
  sap.status = async () => sapAnswer({ reference: 'CP105000903' })
  const active = await service.status(MONA, 'c1', '105000903')
  assert.deepEqual([active.sap, active.proposal], ['active', null])
  assert.deepEqual(sentences(active), ['SAP: aktivt. Optælling: slettet.'])
})

test('Tjek i SAP: a document SAP does not have any more may be marked deleted, but only one Optælling made in this system and year', async t => {
  // MI02 removes a document that is deleted before it is counted: MI03 then says it does not exist (QS4, 105000919).
  const docs = {
    105000901: sapDoc('105000901', 'printed'),
    105000902: sapDoc('105000902', 'printed', { system: undefined }),
    105000903: sapDoc('105000903', 'printed', { year: undefined }),
    105000904: sapDoc('105000904', 'posted'),
  }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  const before = structuredClone(state.stored)
  sap.status = async request => sapMissing(request)
  for (const [user, canApply] of [[BO, false], [MONA, true]]) {
    const gone = await service.status(user, 'c1', '105000901')
    assert.deepEqual([gone.sap, gone.proposal, gone.canApply], ['missing', 'deleted', canApply], user.email)
    assert.deepEqual(sentences(gone), ['SAP: findes ikke (E: Document 105000901 does not exist in calendar year 2026). Optælling: printet.'])
    assert.deepEqual(gone.notes, ['SAP fjerner et dokument helt, når det slettes, før det er talt. Optælling kan derfor rette det til slettet.'])
  }
  // Without the system or the year Optælling made it in, "does not exist" may be the wrong place to look.
  for (const docId of ['105000902', '105000903', '105000904']) {
    const shown = await service.status(MONA, 'c1', docId)
    assert.deepEqual([shown.sap, shown.proposal, shown.canApply, shown.notes], ['missing', null, false, []], docId)
  }
  assert.deepEqual(state.stored, before, 'nothing is saved')
})

test('Tjek i SAP: a counted document SAP does not have is never proposed deleted; one deleted in the app agrees with SAP', async t => {
  const docs = {
    105000901: sapDoc('105000901', 'counted'),
    105000902: sapDoc('105000902', 'counted', { sapUnknown: mark('post', 'counted') }),
    105000903: sapDoc('105000903', 'printed', { sapUnknown: mark('count', 'printed') }),
    105000904: sapDoc('105000904', 'deleted'),
    105000905: sapDoc('105000905', 'deleted', { year: undefined }),
  }
  const { sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  sap.status = async request => sapMissing(request)
  // Only a document deleted before it is counted is known to disappear from SAP (QS4); a counted one may be looked for in the wrong place.
  for (const docId of ['105000901', '105000902']) {
    const shown = await service.status(MONA, 'c1', docId)
    assert.deepEqual([shown.sap, shown.proposal, shown.notes, sentences(shown).length], ['missing', null, [], 1], docId)
  }
  const countUnknown = await service.status(MONA, 'c1', '105000903')
  assert.deepEqual([countUnknown.app, countUnknown.proposal], ['unknown', 'deleted'], 'printed when the count was sent')
  const agreed = await service.status(MONA, 'c1', '105000904')
  assert.deepEqual([agreed.sap, agreed.differences, agreed.proposal], ['missing', [], null], 'deleted in the app, so MI02 removed it')
  assert.equal(sentences(await service.status(MONA, 'c1', '105000905')).length, 1, 'without its year it may be looked for in the wrong place')
})

test('Tjek i SAP: another reference in SAP and other materials are shown, and nothing is proposed', async t => {
  const docs = { 105000901: sapDoc('105000901', 'printed', { lines: [{ material: 'R1', transaction: 'MI04' }, { material: 'R2', transaction: 'MI04' }] }) }
  const { sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  sap.status = async () => sapAnswer({ reference: 'CPOTHER', deleted: 'all', items: [sapItem('R1'), sapItem('R3', { item: 2 })] })
  const other = await service.status(MONA, 'c1', '105000901')
  assert.deepEqual([other.sap, other.proposal], ['deleted', null], 'never taken over from what may be another document')
  assert.deepEqual(sentences(other), [
    'SAP: slettet. Optælling: printet.',
    'Referencen i SAP er CPOTHER, men Optællings er CP105000901. Nummeret kan høre til et andet dokument.',
    'R2 er ikke på dokumentet i SAP.',
    'SAP har R3 på dokumentet, men det har Optælling ikke.',
  ])
})

test('Tjek i SAP: quantities and serial numbers of a counted blocked document (MI04) are held against what Optælling entered and today\'s list', async t => {
  const lines = [{ material: 'INT1-0', serialManaged: true, transaction: 'ZMS_COUNT_SERIAL' }, { material: 'R1', transaction: 'MI04' }]
  const docs = { 105000901: sapDoc('105000901', 'counted', { kind: 'new', stockType: 'blocked', lines, entered: { 'INT1-0': { qty: 2 }, R1: { qty: 3 } } }) }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  state.serials['INT1-0'] = ['A1', 'a3']
  sap.status = async () => sapAnswer({ counted: 'all', items: [sapItem('INT1-0', { counted: 2, serialCount: 2, serials: ['A1', 'A2'] }), sapItem('R1', { item: 2, counted: 5 })], counts: { read: 'read', message: '' } })
  const result = await service.status(MONA, 'c1', '105000901')
  assert.deepEqual([result.sap, result.proposal], ['counted', null])
  assert.deepEqual(sentences(result), [
    'INT1-0: 2 serienumre i SAP og 2 på dagens liste. Mangler i SAP: A3. Ikke på listen: A2.',
    'R1: SAP har talt 5, Optælling har lagt 3 på.',
  ])
  assert.deepEqual(result.items.find(item => item.material === 'INT1-0').serials, { sap: 2, list: 2, same: false, missing: ['A3'], extra: ['A2'] })
  state.serials['INT1-0'] = ['A2', 'A1']
  const same = await service.status(MONA, 'c1', '105000901')
  assert.deepEqual(same.items.find(item => item.material === 'INT1-0').serials, { sap: 2, list: 2, same: true, missing: [], extra: [] })
  assert.deepEqual(sentences(same), ['R1: SAP har talt 5, Optælling har lagt 3 på.'])
})

test('Tjek i SAP: serial numbers of a blocked document that could not be read are said so, and its quantities are never taken over', async t => {
  const lines = [{ material: 'INT1-0', serialManaged: true, transaction: 'ZMS_COUNT_SERIAL' }]
  const docs = { 105000901: sapDoc('105000901', 'printed', { kind: 'new', stockType: 'blocked', lines }) }
  const { sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  const answer = serials => sapAnswer({ counted: 'all', items: [sapItem('INT1-0', { counted: 2, serialCount: serials && serials.length, serials })], counts: { read: 'read', message: '' } })
  sap.status = async () => answer(null)
  const unread = await service.status(MONA, 'c1', '105000901')
  sentences(unread)
  assert.deepEqual([unread.notes, unread.proposal], [['INT1-0: serienumrene kunne ikke læses i SAP. Tjek dem i MI05.'], null])
  sap.status = async () => answer(['A1', 'A2'])
  assert.equal((await service.status(MONA, 'c1', '105000901')).proposal, 'counted')
})

test('Tjek i SAP: serial numbers counted in ZMS_COUNT_SERIAL are not compared, and today\'s list is not fetched for them', async t => {
  // Today's list may hold the long serials (SERGE) where MI05 shows SAP's short ones, and making it may ask SAP and write
  // the long serial cache on M:. Whether MI05 shows serials entered in ZMS_COUNT_SERIAL is not verified in QS4 yet.
  const lines = [{ material: 'INT1-0', serialManaged: true, transaction: 'ZMS_COUNT_SERIAL' }]
  const docs = { 105000902: sapDoc('105000902', 'counted', { kind: 'new', lines, entered: { 'INT1-0': { qty: 2 } } }) }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  sap.status = async () => sapAnswer({ reference: 'CP105000902', counted: 'all', items: [sapItem('INT1-0', { counted: 2, serialCount: 2, serials: ['A1', 'A2'] })], counts: { read: 'read', message: '' } })
  const result = await service.status(MONA, 'c1', '105000902')
  assert.deepEqual([result.items[0].counted, result.items[0].serials, sentences(result)], [2, null, []])
  assert.deepEqual(state.copied, [])
})

test('Tjek i SAP: a document without an SAP number or from another system is refused before SAP; SAP not ready is passed on', async t => {
  const docs = { CPREF1: { id: 'CPREF1', reference: 'CPREF1', status: 'creating', startedAt: new Date(2026, 10, 23, 9).getTime(), sloc: 'D000', stockType: 'unrestricted', kind: 'accessory', lines: [{ material: 'R1' }] }, 105000901: sapDoc('105000901', 'printed', { system: 'QS4' }), 105000902: sapDoc('105000902', 'printed') }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  await assert.rejects(service.status(MONA, 'c1', 'CPREF1'), { code: 'PIDOC_INVALID', message: /intet SAP-nummer/ })
  await assert.rejects(service.status(MONA, 'c1', '105000901'), { code: 'PIDOC_INVALID', message: /QS4/ })
  await assert.rejects(service.status(MONA, 'c1', '105000999'), { code: 'PIDOC_INVALID' })
  assert.deepEqual(state.calls, [])
  sap.status = async () => { throw Object.assign(new Error('SAP_NOT_READY: SAP er ikke klar'), { code: 'SAP_NOT_READY', sapState: 'not-logged-in' }) }
  await assert.rejects(service.status(BO, 'c1', '105000902'), { code: 'SAP_NOT_READY' })
})

// ---- "Ret Optælling til SAP": a manager takes SAP's status over with one click ----

const STATUSES_170 = ['created', 'printed', 'counted', 'posted', 'deleted']

test('Ret Optælling til SAP: only a manager, and only after SAP is read again; deleted in SAP is taken over and logged', async t => {
  const docs = { 105000901: sapDoc('105000901', 'printed') }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  sap.status = async () => sapAnswer({ deleted: 'all', items: [sapItem('R1', { deleted: true })] })
  for (const user of [ANNA, BO]) await assert.rejects(service.applySapStatus(user, 'c1', '105000901'), { code: 'PIDOC_FORBIDDEN', message: /Kun managers/ })
  assert.deepEqual(state.calls, [], 'SAP is not asked for someone who may not change it')
  const result = await service.applySapStatus(MONA, 'c1', '105000901')
  assert.equal(result.applied, 'deleted')
  assert.deepEqual(state.calls, [['status', { docNo: '105000901', year: '2026', counts: true }]])
  const stored = state.stored['105000901']
  assert.deepEqual([stored.status, stored.deletedBy.email, stored.deletedBy.message], ['deleted', 'mona@x', 'Slettet i SAP'])
  assert.deepEqual(stored.sapChecks, [{
    outcome: 'deleted', from: 'printed', sap: { state: 'deleted', counted: 'none', posted: 'none', deleted: 'all', reference: 'CP105000901' }, docNo: '105000901',
    reason: 'Tjek i SAP 23.11.2026 09:00: SAP: slettet. Optælling: printet.', resolvedBy: { email: 'mona@x', name: 'Mona', at: state.clock },
  }])
  // Clients before 1.7.2 write out every sapResolutions entry as a resolved unknown step; this is not one.
  assert.equal(stored.sapResolutions, undefined)
  assert.equal(result.docs.find(doc => doc.id === '105000901').status, 'deleted')
})

test('Ret Optælling til SAP: a document SAP does not have any more is marked deleted, and the log says SAP did not have it', async t => {
  const docs = { 105000901: sapDoc('105000901', 'printed') }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  sap.status = async request => sapMissing(request)
  const result = await service.applySapStatus(MONA, 'c1', '105000901')
  assert.equal(result.applied, 'deleted')
  const stored = state.stored['105000901']
  assert.deepEqual([stored.status, stored.deletedBy.email, stored.deletedBy.message], ['deleted', 'mona@x', 'Slettet i SAP'])
  assert.deepEqual(stored.sapChecks, [{
    outcome: 'deleted', from: 'printed', sap: { state: 'missing', counted: 'none', posted: 'none', deleted: 'none', reference: '' }, docNo: '105000901',
    reason: 'Tjek i SAP 23.11.2026 09:00: SAP: findes ikke (E: Document 105000901 does not exist in calendar year 2026). Optælling: printet.', resolvedBy: { email: 'mona@x', name: 'Mona', at: state.clock },
  }])
  assert.equal(result.docs.find(doc => doc.id === '105000901').status, 'deleted')
})

test('Ret Optælling til SAP: counted in SAP enters SAP\'s quantities, posted in SAP marks the materials "Bogført i SAP"', async t => {
  const docs = {
    105000901: sapDoc('105000901', 'printed', { lines: [{ material: 'R1', transaction: 'MI04' }, { material: 'R2', transaction: 'MI04' }] }),
    105000902: sapDoc('105000902', 'counted', { reference: 'CP105000902', entered: { R1: { qty: 5 } } }),
  }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  sap.status = async () => sapAnswer({ counted: 'all', items: [sapItem('R1', { counted: 5 }), sapItem('R2', { item: 2, counted: 0, zeroCount: true })], counts: { read: 'read', message: '' } })
  assert.equal((await service.applySapStatus(MONA, 'c1', '105000901')).applied, 'counted')
  const counted = state.stored['105000901']
  assert.deepEqual([counted.status, counted.countedBy.email], ['counted', 'mona@x'])
  assert.deepEqual(counted.entered, { R1: { qty: 5, by: 'mona@x', at: state.clock, fromSap: true }, R2: { qty: 0, by: 'mona@x', at: state.clock, fromSap: true } })
  assert.equal((await service.list(MONA, 'c1')).docs.find(doc => doc.id === '105000901').next, 'post', 'the manager can post it next')
  sap.status = async () => sapAnswer({ reference: 'CP105000902', counted: 'all', posted: 'all' })
  assert.equal((await service.applySapStatus(MONA, 'c1', '105000902')).applied, 'posted')
  const posted = state.stored['105000902']
  assert.deepEqual([posted.status, posted.postedBy.email, posted.materialDoc, posted.differences], ['posted', 'mona@x', null, []])
  assert.deepEqual(state.marked, ['R1'])
})

test('Ret Optælling til SAP: posted in SAP is not taken over while a line is deleted on the SAP document or not on it', async t => {
  // A posted document's materials are all marked "Bogført i SAP" when a manager lists the documents (markMissedPostings,
  // also in 1.7.0), so the app cannot mark only the materials SAP posted: it shows the difference instead.
  const lines = [{ material: 'R1', transaction: 'MI04' }, { material: 'R2', transaction: 'MI04' }, { material: 'INT1-0', transaction: 'MI04' }]
  const docs = { 105000901: sapDoc('105000901', 'counted', { lines }) }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  sap.status = async () => sapAnswer({ counted: 'all', posted: 'all', items: [sapItem('R1'), sapItem('R2', { item: 2, deleted: true })] })
  const shown = await service.status(MONA, 'c1', '105000901')
  assert.deepEqual([shown.sap, shown.proposal], ['posted', null])
  assert.deepEqual(sentences(shown), ['SAP: bogført. Optælling: talt.', 'R2 er slettet på dokumentet i SAP.', 'INT1-0 er ikke på dokumentet i SAP.'])
  await assert.rejects(service.applySapStatus(MONA, 'c1', '105000901', 'posted'), { code: 'PIDOC_INVALID' })
  await service.list(MONA, 'c1')
  assert.deepEqual([state.stored['105000901'].status, state.marked], ['counted', []])
})

test('Ret Optælling til SAP: an unknown posting SAP has not done keeps who counted and what was entered; only the mark is settled', async t => {
  const countedBy = { email: 'anna@x', name: 'Anna', at: 7 }
  const entered = { R1: { qty: 5, serials: 5, by: 'anna@x', at: 7 } }
  const docs = { 105000901: sapDoc('105000901', 'counted', { countedBy, entered, sapUnknown: mark('post', 'counted') }) }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  sap.status = async () => sapAnswer({ counted: 'all', items: [sapItem('R1', { counted: 5 })], counts: { read: 'read', message: '' } })
  assert.equal((await service.applySapStatus(MONA, 'c1', '105000901')).applied, 'counted')
  const stored = state.stored['105000901']
  assert.deepEqual([stored.status, stored.countedBy, stored.entered, stored.sapUnknown], ['counted', countedBy, entered, undefined])
  assert.deepEqual([stored.sapChecks[0].outcome, stored.sapChecks[0].from, stored.sapChecks[0].unknown.step], ['counted', 'counted', 'post'])
})

test('Ret Optælling til SAP: SAP must still show what the manager saw; quantities SAP would not show are named; an unknown document is invalid', async t => {
  const docs = { 105000901: sapDoc('105000901', 'printed') }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  const before = structuredClone(state.stored)
  // The manager saw "deleted", but SAP has counted it since.
  sap.status = async () => sapAnswer({ counted: 'all', items: [sapItem('R1', { counted: 5 })], counts: { read: 'read', message: '' } })
  await assert.rejects(service.applySapStatus(MONA, 'c1', '105000901', 'deleted'), { code: 'PIDOC_CHANGED', message: /SAP viser nu noget andet/ })
  const locked = 'E: User D00K418 blocks physical inventory document 105000901 2026'
  sap.status = async () => sapAnswer({ counted: 'all', items: [sapItem('R1')], counts: { read: 'locked', message: locked } })
  await assert.rejects(service.applySapStatus(MONA, 'c1', '105000901', 'counted'), { code: 'PIDOC_INVALID', message: new RegExp(`kunne ikke læses i SAP: ${locked}`) })
  assert.deepEqual(state.stored, before)
  await assert.rejects(service.applySapStatus(MONA, 'c1', '105000999'), { code: 'PIDOC_INVALID' })
})

test('Ret Optælling til SAP: nothing to take over or backwards is refused; a document changed meanwhile is refused; nothing is saved', async t => {
  const docs = { 105000901: sapDoc('105000901', 'printed'), 105000902: sapDoc('105000902', 'posted', { reference: 'CP105000902' }) }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  const before = structuredClone(state.stored)
  sap.status = async () => sapAnswer()
  await assert.rejects(service.applySapStatus(MONA, 'c1', '105000901'), { code: 'PIDOC_INVALID', message: /SAP viser ikke noget/ })
  sap.status = async () => sapAnswer({ reference: 'CP105000902', counted: 'all', items: [sapItem('R1', { counted: 5 })], counts: { read: 'read', message: '' } })
  await assert.rejects(service.applySapStatus(MONA, 'c1', '105000902'), { code: 'PIDOC_INVALID' }, 'never back from posted')
  assert.deepEqual(state.stored, before)
  // Another PC printed and counted it while SAP was read: what was compared is not what is stored any more.
  sap.status = async () => { state.stored['105000901'].status = 'counted'; return sapAnswer({ deleted: 'all' }) }
  await assert.rejects(service.applySapStatus(MONA, 'c1', '105000901'), { code: 'PIDOC_CHANGED' })
  assert.equal(state.stored['105000901'].status, 'counted')
  assert.equal(state.stored['105000901'].sapChecks, undefined)
})

test('Ret Optælling til SAP: an unknown document is settled by what SAP shows, the mark is logged, and only statuses 1.7.0 knows are written', async t => {
  const sent = [{ material: 'R1', qty: 5 }]
  const docs = {
    105000901: sapDoc('105000901', 'printed', { sapUnknown: mark('count', 'printed', { materials: sent }) }),
    105000902: sapDoc('105000902', 'counted', { reference: 'CP105000902', sapUnknown: mark('post', 'counted') }),
  }
  const { state, sap, service } = flow(t, { docs, rows: COUNT_ROWS })
  sap.status = async () => sapAnswer({ counted: 'all', items: [sapItem('R1', { counted: 5 })], counts: { read: 'read', message: '' } })
  const checked = await service.status(MONA, 'c1', '105000901')
  assert.deepEqual([checked.app, checked.proposal], ['unknown', 'counted'])
  await service.applySapStatus(MONA, 'c1', '105000901')
  sap.status = async () => sapAnswer({ reference: 'CP105000902', counted: 'all', posted: 'all' })
  await service.applySapStatus(MONA, 'c1', '105000902')
  for (const [docId, status, step] of [['105000901', 'counted', 'count'], ['105000902', 'posted', 'post']]) {
    const stored = state.stored[docId]
    assert.equal(stored.status, status)
    assert.ok(STATUSES_170.includes(stored.status))
    assert.equal(stored.sapUnknown, undefined, 'settled')
    assert.equal(stored.sapChecks.at(-1).unknown.step, step, 'the mark it settled is logged')
  }
  assert.deepEqual((await service.list(MONA, 'c1')).docs.map(doc => doc.status).sort(), ['counted', 'posted'])
})