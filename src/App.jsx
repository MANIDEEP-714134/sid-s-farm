
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Milk, FlaskConical, UploadCloud, Search, Printer, ShieldCheck,
  FileUp, LayoutDashboard, ClipboardList, AlertTriangle, FileDown
} from 'lucide-react'

const GROUPS = {
  'Antibiotics & hormones': [
    ['betaLactam', 'Beta-Lactam'],
    ['tetracycline', 'Tetracycline'],
    ['sulfonamides', 'Sulfonamides'],
    ['oxytocin', 'Induced Hormones (Oxytocin)']
  ],
  'Adulterants': [
    ['urea', 'Urea'],
    ['starch', 'Starch'],
    ['sugar', 'Sugar'],
    ['glucose', 'Glucose'],
    ['maltodextrin', 'Maltodextrin']
  ],
  'Preservatives & neutralizers': [
    ['formalin', 'Formalin'],
    ['hydrogenPeroxide', 'Hydrogen Peroxide'],
    ['sodiumCarbonate', 'Sodium Carbonate']
  ],
  'Synthetic additives': [
    ['detergents', 'Detergents'],
    ['vegetableOil', 'Vegetable Oil'],
    ['melamine', 'Melamine']
  ]
}

const PARAMS = Object.values(GROUPS).flat()

const LIMITS = {
  'Whole Cow Milk': { fatMin: 3.2, snfMin: 8.3, fatMax: null },
  'Whole Buffalo Milk': { fatMin: 5, snfMin: 9, fatMax: null },
  'Skim Milk': { fatMin: 0, snfMin: 8.7, fatMax: 0.5 }
}

const today = () => new Date().toISOString().slice(0, 10)

const blankForm = () => ({
  batchNumber: '',
  productType: 'Whole Cow Milk',
  center: '',
  testDate: today(),
  fat: '',
  snf: '',
  acidity: '',
  ...Object.fromEntries(PARAMS.map(([key]) => [key, false]))
})

const samples = [
  {
    ...blankForm(),
    batchNumber: 'SF-HYD-181226-A',
    productType: 'Whole Cow Milk',
    center: 'Hyderabad — Gachibowli',
    testDate: '2026-12-18',
    fat: 3.8,
    snf: 8.6,
    acidity: 0.145
  },
  {
    ...blankForm(),
    batchNumber: 'SF-HYD-181226-B',
    productType: 'Whole Buffalo Milk',
    center: 'Hyderabad — Medchal',
    testDate: '2026-12-18',
    fat: 6.2,
    snf: 9.4,
    acidity: 0.15
  },
  {
    ...blankForm(),
    batchNumber: 'SF-VJA-181226-C',
    productType: 'Whole Cow Milk',
    center: 'Vijayawada — Gannavaram',
    testDate: '2026-12-18',
    fat: 2.9,
    snf: 8.1,
    acidity: 0.19,
    urea: true,
    formalin: true
  }
]

// ========================================
// CSV PARSER
// ========================================

function csvParse(text) {
  text = text.replace(/^\uFEFF/, '')

  const rows = []
  let row = []
  let value = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    const next = text[i + 1]

    if (char === '"' && inQuotes && next === '"') {
      value += '"'
      i++
    } else if (char === '"') {
      inQuotes = !inQuotes
    } else if (char === ',' && !inQuotes) {
      row.push(value.trim())
      value = ''
    } else if ((char === '\n' || char === '\r') && !inQuotes) {
      row.push(value.trim())

      if (row.some(cell => cell !== '')) rows.push(row)

      row = []
      value = ''

      if (char === '\r' && next === '\n') i++
    } else {
      value += char
    }
  }

  if (inQuotes) {
    throw new Error('CSV contains an unclosed quotation mark.')
  }

  row.push(value.trim())
  if (row.some(cell => cell !== '')) rows.push(row)

  if (rows.length < 2) {
    throw new Error('CSV needs a header and at least one data row.')
  }

  const headers = rows[0].map(h => h.replace(/^\uFEFF/, '').trim())

  if (headers.some(h => !h)) {
    throw new Error('CSV contains an empty column header.')
  }

  if (new Set(headers).size !== headers.length) {
    throw new Error('CSV contains duplicate column headers.')
  }

  if (!headers.includes('batchNumber')) {
    throw new Error('Missing batchNumber column. Check your CSV headers.')
  }

  return rows.slice(1).map((values, index) => {
    if (values.length !== headers.length) {
      throw new Error(
        `CSV row ${index + 2} has ${values.length} values, but the header has ${headers.length} columns.`
      )
    }

    return Object.fromEntries(
      headers.map((header, i) => [header, values[i]])
    )
  })
}

const truthy = value => {
  if (typeof value === 'boolean') return value

  return [
    'true', '1', 'yes', 'present',
    'detected', 'fail', 'positive'
  ].includes(String(value ?? '').trim().toLowerCase())
}

// ========================================
// DATE NORMALIZATION
// Supports YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY
// ========================================


function normalizeDate(value) {
  const date = String(value ?? '').trim();

  let year, month, day;

  // Format: YYYY-MM-DD
  let match = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);

  if (match) {
    [, year, month, day] = match;
  } else {
    // Formats: DD-MM-YYYY or DD/MM/YYYY
    match = date.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);

    if (!match) {
      throw new Error(
        `Invalid date "${date}". Use YYYY-MM-DD or DD-MM-YYYY.`
      );
    }

    [, day, month, year] = match;
  }

  year = Number(year);
  month = Number(month);
  day = Number(day);

  // Validate using UTC to avoid timezone conversion errors
  const check = new Date(Date.UTC(year, month - 1, day));

  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date: ${date}`);
  }

  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}


// ========================================
// NORMALIZE CSV / JSON DATA
// ========================================

function normalize(o) {
  const get = (...keys) => {
    const key = keys.find(k => o[k] !== undefined)
    return key ? o[key] : ''
  }

  let productType = get(
    'productType',
    'product_type',
    'product',
    'Product Type'
  ) || 'Whole Cow Milk'

  if (!LIMITS[productType]) {
    const p = String(productType).toLowerCase()

    productType = p.includes('buffalo')
      ? 'Whole Buffalo Milk'
      : p.includes('skim')
        ? 'Skim Milk'
        : 'Whole Cow Milk'
  }

  const rawFat = get('fat', 'fatPercent', 'fat_percent', 'Fat %')
  const rawSnf = get('snf', 'snfPercent', 'snf_percent', 'SNF %')
  const rawAcidity = get('acidity', 'Acidity')

  if (
    String(rawFat).trim() === '' ||
    String(rawSnf).trim() === '' ||
    String(rawAcidity).trim() === ''
  ) {
    throw new Error('Fat, SNF and acidity are required.')
  }

  const b = {
    batchNumber: String(
      get('batchNumber', 'batch_number', 'batch', 'Batch Number')
    ).trim(),

    productType,

    center: String(
      get('center', 'collectionCenter', 'collection_center', 'Collection Center')
    ).trim(),

    testDate: normalizeDate(
      get('testDate', 'test_date', 'date', 'Test Date')
    ),

    fat: Number(rawFat),
    snf: Number(rawSnf),
    acidity: Number(rawAcidity)
  }

  PARAMS.forEach(([key]) => {
    const snake = key.replace(/[A-Z]/g, m => '_' + m.toLowerCase())
    b[key] = truthy(o[key] ?? o[snake])
  })

  if (!b.batchNumber) {
    throw new Error('A batch number is missing.')
  }

  if (!b.center) {
    throw new Error(`Batch ${b.batchNumber}: collection center is missing.`)
  }

  if (![b.fat, b.snf, b.acidity].every(Number.isFinite)) {
    throw new Error(`Batch ${b.batchNumber}: invalid numeric values.`)
  }

  if (
    b.fat < 0 || b.fat > 100 ||
    b.snf < 0 || b.snf > 100 ||
    b.acidity < 0 || b.acidity > 5
  ) {
    throw new Error(
      `Batch ${b.batchNumber}: numeric values are outside valid ranges.`
    )
  }

  return b
}

// ========================================
// QUALITY ANALYSIS
// ========================================

function analyze(b) {
  const t = LIMITS[b.productType] || LIMITS['Whole Cow Milk']

  const checks = [
    {
      name: 'Fat',
      value: `${b.fat}%`,
      rule: t.fatMax !== null ? `≤ ${t.fatMax}%` : `≥ ${t.fatMin}%`,
      ok: t.fatMax !== null
        ? Number(b.fat) <= t.fatMax
        : Number(b.fat) >= t.fatMin,
      detail: 'Configured compositional requirement'
    },
    {
      name: 'SNF',
      value: `${b.snf}%`,
      rule: `≥ ${t.snfMin}%`,
      ok: Number(b.snf) >= t.snfMin,
      detail: 'Configured compositional requirement'
    },
    {
      name: 'Acidity',
      value: `${b.acidity}%`,
      rule: '0.13–0.17%',
      ok: Number(b.acidity) >= 0.13 && Number(b.acidity) <= 0.17,
      detail: 'Internal demo screening range'
    }
  ]

  PARAMS.forEach(([key, name]) => {
    checks.push({
      name,
      value: b[key] ? 'PRESENT' : 'NOT DETECTED',
      rule: 'Absent / not detected',
      ok: !b[key],
      detail: 'Internal screening rule'
    })
  })

  const failed = checks.filter(x => !x.ok)

  return {
    checks,
    failed,
    status: failed.length ? 'REJECTED' : 'APPROVED',
    action: failed.length
      ? 'Held / quarantined — dispatch blocked'
      : 'Eligible for QA release review'
  }
}

function enrich(b) {
  return {
    ...b,
    ...analyze(b),
    createdAt: new Date().toISOString()
  }
}

// ========================================
// LOCAL STORAGE
// ========================================

function loadStore() {
  try {
    const x = JSON.parse(
      localStorage.getItem('milksure_batches') || 'null'
    )

    return Array.isArray(x) ? x : samples.map(enrich)
  } catch {
    return samples.map(enrich)
  }
}

function saveStore(rows) {
  localStorage.setItem('milksure_batches', JSON.stringify(rows))
}

// ========================================
// UI COMPONENTS
// ========================================

function Pill({ status }) {
  return (
    <span className={`pill ${
      status === 'APPROVED'
        ? 'pass'
        : status === 'REJECTED'
          ? 'fail'
          : 'neutral'
    }`}>
      {status}
    </span>
  )
}

function Metric({ label, value, tone = 'text-slate-900', note }) {
  return (
    <div className="card p-4">
      <div className="text-xs font-bold text-slate-500">{label}</div>
      <div className={`text-3xl font-extrabold tracking-tight mt-2 ${tone}`}>
        {value}
      </div>
      <div className="text-[10px] text-slate-400 mt-1">{note}</div>
    </div>
  )
}

// ========================================
// MAIN APPLICATION
// ========================================

export default function App() {
  const [batches, setBatches] = useState(loadStore)
  const [tab, setTab] = useState('dashboard')
  const [form, setForm] = useState(blankForm)
  const [result, setResult] = useState(null)
  const [query, setQuery] = useState('')
  const [tableQuery, setTableQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [toast, setToast] = useState('')
  const fileRef = useRef(null)

  useEffect(() => {
    saveStore(batches)
  }, [batches])

  useEffect(() => {
    if (!toast) return

    const t = setTimeout(() => setToast(''), 3500)
    return () => clearTimeout(t)
  }, [toast])

  const approved = batches.filter(x => x.status === 'APPROVED').length
  const rejected = batches.length - approved
  const rate = batches.length
    ? Math.round(approved / batches.length * 100)
    : 0

  const rejectedRows = batches.filter(x => x.status === 'REJECTED')

  const filtered = useMemo(
    () => batches.filter(b =>
      (statusFilter === 'all' || b.status === statusFilter) &&
      `${b.batchNumber} ${b.center} ${b.productType}`
        .toLowerCase()
        .includes(tableQuery.toLowerCase())
    ),
    [batches, statusFilter, tableQuery]
  )

  const update = (key, value) =>
    setForm(f => ({ ...f, [key]: value }))

  function process(b) {
    if (
      batches.some(
        x => x.batchNumber.toLowerCase() === String(b.batchNumber).toLowerCase()
      )
    ) {
      setToast(`Duplicate batch number: ${b.batchNumber}`)
      return
    }

    const record = enrich(b)

    setBatches(old => [record, ...old])
    setResult(record)

    setToast(
      record.status === 'APPROVED'
        ? 'Batch passed all configured checks.'
        : 'Batch rejected and logged.'
    )

    setTab('lab')
  }

  function submit(e) {
    e.preventDefault()

    process({
      ...form,
      fat: Number(form.fat),
      snf: Number(form.snf),
      acidity: Number(form.acidity)
    })
  }

  function sample() {
    const b = {
      ...blankForm(),
      batchNumber: `SF-HYD-${today().slice(2).replaceAll('-', '')}-${String(batches.length + 1).padStart(2, '0')}`,
      center: 'Hyderabad — Sample Collection Center',
      fat: 3.7,
      snf: 8.5,
      acidity: 0.145
    }

    process(b)
  }

  // ======================================
  // CSV / JSON IMPORT
  // ======================================

  async function importFile(file) {
    if (!file) return

    try {
      const extension = file.name.toLowerCase()

      if (!extension.endsWith('.csv') && !extension.endsWith('.json')) {
        throw new Error('Please upload a CSV or JSON file.')
      }

      const txt = await file.text()

      const parsed = extension.endsWith('.json')
        ? JSON.parse(txt)
        : csvParse(txt)

      if (
        !Array.isArray(parsed) &&
        (parsed === null || typeof parsed !== 'object')
      ) {
        throw new Error('Invalid file data.')
      }

      const inputRows = Array.isArray(parsed) ? parsed : [parsed]

      if (!inputRows.length) {
        throw new Error('The uploaded file contains no batch records.')
      }

      const rows = inputRows.map(normalize)

      const names = new Set(
        batches.map(x => x.batchNumber.toLowerCase())
      )

      rows.forEach(b => {
        const name = b.batchNumber.toLowerCase()

        if (names.has(name)) {
          throw new Error(`Duplicate batch number: ${b.batchNumber}`)
        }

        names.add(name)
      })

      const records = rows.map(enrich)

      setBatches(old => [...records, ...old])
      setResult(records[0])

      setToast(
        `${records.length} batch(es) imported and analyzed successfully.`
      )

    } catch (err) {
      setToast(`Import error: ${err.message}`)
    }

    if (fileRef.current) {
      fileRef.current.value = ''
    }
  }

  // ======================================
  // DOWNLOAD CSV TEMPLATE
  // ======================================

  function downloadTemplate() {
    const headers = [
      'batchNumber',
      'productType',
      'center',
      'testDate',
      'fat',
      'snf',
      'acidity',
      ...PARAMS.map(x => x[0])
    ]

    const row = [
      'SF-HYD-181226-X',
      'Whole Cow Milk',
      'Hyderabad Center',
      '2026-12-18',
      3.7,
      8.5,
      0.145,
      ...PARAMS.map(() => false)
    ]

    const csv = [
      headers.join(','),
      row.join(',')
    ].join('\r\n')

    const blob = new Blob(
      ['\uFEFF' + csv],
      { type: 'text/csv;charset=utf-8;' }
    )

    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')

    a.href = url
    a.download = 'milksure-lab-template.csv'
    a.click()

    URL.revokeObjectURL(url)
  }

  const lookup = batches.find(
    b => b.batchNumber.toLowerCase() === query.trim().toLowerCase()
  )

  const nav = [
    ['dashboard', 'Overview', LayoutDashboard],
    ['lab', 'Lab entry & upload', FlaskConical],
    ['lookup', 'Public batch lookup', Search],
    ['rejected', 'Rejected milk', AlertTriangle],
    ['standards', 'Standards & rules', ClipboardList]
  ]

  const goLookup = id => {
    setQuery(id)
    setTab('lookup')
  }

  return (
    <div className="min-h-screen">

      <header className="bg-white border-b border-emerald-950/10 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-3">

          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-800 text-white grid place-items-center">
              <Milk size={21} />
            </div>

            <div>
              <div className="brand font-extrabold text-lg text-emerald-950">
                MilkSure <span className="text-emerald-600">QC</span>
              </div>
              <div className="text-[10px] text-slate-500 font-bold tracking-widest uppercase">
                Dairy quality control portal
              </div>
            </div>
          </div>

          <div className="hidden md:flex items-center gap-2 text-xs text-slate-500">
            <span className="w-2 h-2 bg-emerald-500 rounded-full" />
            Local demo environment · {new Date().toLocaleDateString('en-IN')}
          </div>

          <button className="btn btn-light no-print" onClick={() => setTab('lab')}>
            <FlaskConical size={16} /> Lab workspace
          </button>

        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6">

        <div className="mb-6">
          <div className="text-xs font-extrabold uppercase tracking-[.15em] text-emerald-700 mb-2">
            Quality you can verify
          </div>

          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
            Dairy Quality Control <span className="text-emerald-700">& Batch Approval</span>
          </h1>

          <p className="text-sm text-slate-500 mt-2">
            Review laboratory results, apply configured screening rules, and publish traceable batch certificates.
          </p>
        </div>

        <nav className="tabsbar flex gap-1 overflow-x-auto bg-white p-1.5 rounded-xl border border-slate-200 mb-6 no-print">
          {nav.map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`navbtn flex items-center gap-2 ${tab === id ? 'active' : ''}`}
            >
              <Icon size={15} /> {label}
            </button>
          ))}
        </nav>

        {/* DASHBOARD */}

        {tab === 'dashboard' && (
          <div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
              <Metric label="Total batches tested" value={batches.length} note="All processed records" />
              <Metric label="Approved batches" value={approved} tone="text-emerald-700" note="Passed all configured checks" />
              <Metric label="Rejected batches" value={rejected} tone="text-red-600" note="At least one failed check" />
              <Metric label="Pass rate" value={`${rate}%`} note="Approved / total batches" />
            </div>

            <div className="grid lg:grid-cols-3 gap-4 mb-5">

              <div className="card p-5 lg:col-span-2">

                <div className="flex justify-between items-center mb-4">
                  <div>
                    <h2 className="font-extrabold">Latest batch activity</h2>
                    <p className="text-xs text-slate-500 mt-1">
                      Most recently processed laboratory decisions
                    </p>
                  </div>

                  <button className="btn btn-light no-print" onClick={() => setTab('lab')}>
                    ＋ Add batch
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table>
                    <thead>
                      <tr>
                        <th>Batch number</th>
                        <th>Product</th>
                        <th>Test date</th>
                        <th>Decision</th>
                        <th>Checks</th>
                        <th />
                      </tr>
                    </thead>

                    <tbody>
                      {batches.slice(0, 5).map(b => (
                        <tr key={b.batchNumber}>
                          <td className="font-bold">{b.batchNumber}</td>
                          <td>{b.productType}</td>
                          <td>{b.testDate}</td>
                          <td><Pill status={b.status} /></td>
                          <td>{b.checks.length - b.failed.length}/{b.checks.length}</td>
                          <td>
                            <button className="text-emerald-700 font-bold" onClick={() => goLookup(b.batchNumber)}>
                              View
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

              </div>

              <div className="card p-5">
                <h2 className="font-extrabold">Decision summary</h2>
                <p className="text-xs text-slate-500 mt-1 mb-5">
                  Current batch distribution
                </p>

                <div className="flex items-center gap-4">
                  <div
                    className="w-28 h-28 rounded-full grid place-items-center shrink-0"
                    style={{
                      background: `conic-gradient(#159765 0 ${rate * 3.6}deg,#dc5555 ${rate * 3.6}deg 360deg)`
                    }}
                  >
                    <div className="w-20 h-20 rounded-full bg-white grid place-items-center font-extrabold text-xl">
                      {rate}%
                    </div>
                  </div>

                  <div className="space-y-3 text-xs">
                    <div>🟢 Approved <b>{approved}</b></div>
                    <div>🔴 Rejected <b>{rejected}</b></div>
                  </div>
                </div>

                <div className="mt-6 p-3 rounded-xl bg-blue-50 text-blue-900 text-xs leading-relaxed">
                  <b>Quality note</b><br />
                  Automated screening does not replace validated laboratory methods or authorized release.
                </div>
              </div>

            </div>

            <div className="card p-5">

              <div className="flex flex-wrap justify-between gap-3 items-center mb-4">
                <div>
                  <h2 className="font-extrabold">All processed batches</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Search and filter batch records
                  </p>
                </div>

                <div className="flex gap-2">
                  <input
                    className="field !w-48"
                    placeholder="Search batch / center"
                    value={tableQuery}
                    onChange={e => setTableQuery(e.target.value)}
                  />

                  <select
                    className="field !w-36"
                    value={statusFilter}
                    onChange={e => setStatusFilter(e.target.value)}
                  >
                    <option value="all">All statuses</option>
                    <option value="APPROVED">APPROVED</option>
                    <option value="REJECTED">REJECTED</option>
                  </select>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table>
                  <thead>
                    <tr>
                      <th>Batch number</th>
                      <th>Collection center</th>
                      <th>Product</th>
                      <th>Date</th>
                      <th>Fat</th>
                      <th>SNF</th>
                      <th>Acidity</th>
                      <th>Status</th>
                    </tr>
                  </thead>

                  <tbody>
                    {filtered.map(b => (
                      <tr key={b.batchNumber}>
                        <td className="font-bold">{b.batchNumber}</td>
                        <td>{b.center}</td>
                        <td>{b.productType}</td>
                        <td>{b.testDate}</td>
                        <td>{b.fat}%</td>
                        <td>{b.snf}%</td>
                        <td>{b.acidity}%</td>
                        <td><Pill status={b.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

            </div>
          </div>
        )}

        {/* LAB ENTRY AND UPLOAD */}

        {tab === 'lab' && (
          <div className="grid lg:grid-cols-5 gap-4">

            <div className="lg:col-span-2 space-y-4">

              <div className="card p-5">

                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h2 className="font-extrabold">Import lab report</h2>
                    <p className="text-xs text-slate-500 mt-1">
                      Upload CSV or JSON batch data
                    </p>
                  </div>
                  <FileUp className="text-emerald-700" />
                </div>

                <div
                  className="drop p-6 text-center cursor-pointer"
                  onClick={() => fileRef.current?.click()}
                  onDragOver={e => e.preventDefault()}
                  onDrop={e => {
                    e.preventDefault()
                    importFile(e.dataTransfer.files[0])
                  }}
                >
                  <UploadCloud className="mx-auto text-emerald-800 mb-3" size={30} />

                  <div className="font-bold text-sm">Drop report file here</div>

                  <div className="text-xs text-slate-500 mt-1">
                    or click to browse · .csv, .json
                  </div>

                  <input
                    ref={fileRef}
                    type="file"
                    accept=".csv,.json,application/json,text/csv"
                    className="hidden"
                    onChange={e => importFile(e.target.files?.[0])}
                  />
                </div>

                <div className="flex flex-col sm:flex-row gap-2 mt-3">
                  <button className="btn btn-green flex-1" onClick={sample}>
                    Load Sample Batch
                  </button>

                  <button className="btn btn-outline" onClick={downloadTemplate}>
                    <FileDown size={15} /> CSV template
                  </button>
                </div>

                <p className="text-[10px] text-slate-400 mt-3">
                  JSON can contain one batch object or an array. Boolean true means detected/present (fail); false means absent (pass).
                </p>

              </div>

              <div className="card p-5">
                <h3 className="font-extrabold text-sm mb-2">CSV columns</h3>

                <p className="text-xs text-slate-500 leading-relaxed">
                  batchNumber, productType, center, testDate, fat, snf, acidity, followed by the 15 parameter keys. Use a unique batch number for each row.
                </p>
              </div>

            </div>

            <div className="lg:col-span-3 card p-5">

              <div className="flex justify-between items-center mb-4">
                <div>
                  <h2 className="font-extrabold">Manual laboratory entry</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Enter results and run automated screening
                  </p>
                </div>

                <span className="pill neutral">LAB TECHNICIAN</span>
              </div>

              <form onSubmit={submit}>

                <div className="grid sm:grid-cols-2 gap-3">

                  <div>
                    <label className="lbl">Batch number *</label>
                    <input
                      className="field"
                      required
                      value={form.batchNumber}
                      onChange={e => update('batchNumber', e.target.value)}
                      placeholder="SF-HYD-181226-A"
                    />
                  </div>

                  <div>
                    <label className="lbl">Product type *</label>
                    <select
                      className="field"
                      value={form.productType}
                      onChange={e => update('productType', e.target.value)}
                    >
                      {Object.keys(LIMITS).map(x => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="lbl">Collection center *</label>
                    <input
                      className="field"
                      required
                      value={form.center}
                      onChange={e => update('center', e.target.value)}
                      placeholder="Hyderabad — Gachibowli"
                    />
                  </div>

                  <div>
                    <label className="lbl">Test date *</label>
                    <input
                      type="date"
                      className="field"
                      required
                      value={form.testDate}
                      onChange={e => update('testDate', e.target.value)}
                    />
                  </div>

                  <div>
                    <label className="lbl">Fat (%) *</label>
                    <input
                      type="number"
                      step=".01"
                      min="0"
                      max="100"
                      className="field"
                      required
                      value={form.fat}
                      onChange={e => update('fat', e.target.value)}
                    />
                  </div>

                  <div>
                    <label className="lbl">SNF (%) *</label>
                    <input
                      type="number"
                      step=".01"
                      min="0"
                      max="100"
                      className="field"
                      required
                      value={form.snf}
                      onChange={e => update('snf', e.target.value)}
                    />
                  </div>

                  <div>
                    <label className="lbl">Acidity (% lactic acid) *</label>
                    <input
                      type="number"
                      step=".001"
                      min="0"
                      max="5"
                      className="field"
                      required
                      value={form.acidity}
                      onChange={e => update('acidity', e.target.value)}
                    />
                  </div>

                  <div className="rounded-lg bg-blue-50 p-3 text-xs text-blue-900">
                    <b>Composition rule</b>
                    <div className="mt-1">
                      Fat {LIMITS[form.productType].fatMax !== null
                        ? `≤ ${LIMITS[form.productType].fatMax}%`
                        : `≥ ${LIMITS[form.productType].fatMin}%`}
                      {' '}· SNF ≥ {LIMITS[form.productType].snfMin}%
                    </div>
                  </div>

                </div>

                <div className="border-t border-slate-100 my-5" />

                <div className="flex flex-wrap justify-between items-center mb-2">
                  <h3 className="font-extrabold text-sm">
                    Safety & adulteration screening
                  </h3>
                  <span className="text-[10px] text-slate-500">
                    Tick PRESENT / DETECTED to fail
                  </span>
                </div>

                <div className="grid sm:grid-cols-2 gap-x-8">

                  {Object.entries(GROUPS).map(([group, items]) => (
                    <div key={group} className="contents">

                      <div className="sm:col-span-2 mt-3 text-[10px] font-extrabold uppercase tracking-widest text-emerald-800">
                        {group}
                      </div>

                      {items.map(([key, label]) => (
                        <label key={key} className="parameter cursor-pointer">
                          <span className="text-xs font-semibold text-slate-700">
                            {label}
                          </span>

                          <span className="switch text-red-600">
                            <input
                              type="checkbox"
                              checked={!!form[key]}
                              onChange={e => update(key, e.target.checked)}
                            />
                            PRESENT
                          </span>
                        </label>
                      ))}

                    </div>
                  ))}

                </div>

                <div className="flex flex-wrap justify-end gap-2 mt-5">

                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => {
                      setForm(blankForm())
                      setResult(null)
                    }}
                  >
                    Clear form
                  </button>

                  <button type="submit" className="btn btn-green">
                    <ShieldCheck size={16} /> Analyze & decide batch
                  </button>

                </div>

              </form>

            </div>

            {/* ANALYSIS RESULT */}

            {result && (
              <div className="card p-5 lg:col-span-5">

                <div className="flex flex-wrap justify-between gap-3 mb-4">
                  <div>
                    <div className="text-xs font-bold text-slate-500">
                      AUTOMATED DECISION · {result.batchNumber}
                    </div>

                    <h3 className="text-xl font-extrabold mt-1">
                      {result.status === 'APPROVED'
                        ? 'Batch checks passed'
                        : 'Batch failed screening'}
                    </h3>

                    <p className="text-xs text-slate-500 mt-1">
                      {result.failed.length} failed of {result.checks.length} checks
                    </p>
                  </div>

                  <Pill status={result.status} />
                </div>

                <div className="grid sm:grid-cols-2 gap-x-8">

                  {result.checks.map(c => (
                    <div key={c.name} className="parameter">
                      <div>
                        <div className="text-xs font-bold">{c.name}</div>
                        <div className="text-[10px] text-slate-500">
                          {c.value} · Rule: {c.rule}
                        </div>
                      </div>

                      <span className={`pill ${c.ok ? 'pass' : 'fail'}`}>
                        {c.ok ? 'PASS' : 'FAIL'}
                      </span>
                    </div>
                  ))}

                </div>

                <div className={`mt-4 p-3 rounded-xl text-xs ${
                  result.failed.length
                    ? 'bg-red-50 text-red-900'
                    : 'bg-emerald-50 text-emerald-900'
                }`}>
                  <b>
                    {result.failed.length ? 'Reason for rejection: ' : 'Decision: '}
                  </b>

                  {result.failed.length
                    ? result.failed.map(x => x.name).join(', ') +
                      ' did not meet the configured rule.'
                    : 'All supplied parameters passed the configured screening rules.'}

                  {' '}{result.action}
                </div>

              </div>
            )}

          </div>
        )}

        {/* PUBLIC BATCH LOOKUP */}

        {tab === 'lookup' && (
          <div className="max-w-3xl mx-auto">

            <div className="text-center mb-6">
              <div className="w-14 h-14 bg-blue-100 text-blue-800 rounded-2xl grid place-items-center mx-auto mb-3">
                <Search size={28} />
              </div>

              <h2 className="text-2xl font-extrabold">
                Milk batch verification
              </h2>

              <p className="text-sm text-slate-500 mt-2">
                Enter the batch number printed on your milk pack.
              </p>
            </div>

            <div className="card p-4 flex gap-2">
              <input
                className="field flex-1"
                placeholder="e.g. SF-HYD-181226-A"
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && setQuery(e.currentTarget.value)}
              />

              <button className="btn btn-green" onClick={() => setQuery(query.trim())}>
                <Search size={16} /> Verify
              </button>
            </div>

            {query.trim() && (
              <div className="mt-4">
                {lookup ? (
                  <Certificate batch={lookup} />
                ) : (
                  <div className="card p-5 text-center">
                    <b className="text-red-700">Batch not found</b>
                    <p className="text-xs text-slate-500 mt-1">
                      Check the batch number and try again.
                    </p>
                  </div>
                )}
              </div>
            )}

            <p className="text-center text-[10px] text-slate-400 mt-5">
              Local demo records only. Production public lookup requires a secured shared backend.
            </p>

          </div>
        )}

        {/* REJECTED BATCHES */}

        {tab === 'rejected' && (
          <div>

            <div className="flex flex-wrap justify-between gap-3 items-center mb-4">
              <div>
                <h2 className="text-xl font-extrabold">Rejected milk registry</h2>
                <p className="text-sm text-slate-500 mt-1">
                  Traceability log for batches that failed one or more checks.
                </p>
              </div>

              <span className="pill fail">{rejected} REJECTED</span>
            </div>

            <div className="card overflow-x-auto">

              <table>
                <thead>
                  <tr>
                    <th>Batch number</th>
                    <th>Date</th>
                    <th>Product / center</th>
                    <th>Failed parameters</th>
                    <th>Action taken</th>
                    <th />
                  </tr>
                </thead>

                <tbody>
                  {rejectedRows.map(b => (
                    <tr key={b.batchNumber}>
                      <td className="font-bold">{b.batchNumber}</td>
                      <td>{b.testDate}</td>
                      <td>
                        {b.productType}
                        <div className="text-[10px] text-slate-400">{b.center}</div>
                      </td>
                      <td className="text-red-700 font-semibold">
                        {b.failed.map(x => x.name).join(', ')}
                      </td>
                      <td>{b.action}</td>
                      <td>
                        <button className="text-emerald-700 font-bold" onClick={() => goLookup(b.batchNumber)}>
                          Details
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {!rejectedRows.length && (
                <p className="text-center text-slate-400 text-sm py-8">
                  No rejected batches.
                </p>
              )}

            </div>

            <div className="mt-4 text-xs text-slate-500 bg-red-50 border border-red-100 rounded-xl p-4">
              <b className="text-red-800">Registry policy:</b>
              {' '}Rejected batches remain in this browser's local audit list. Actual quarantine/disposal must follow your approved SOP.
            </div>

          </div>
        )}

        {/* STANDARDS */}

        {tab === 'standards' && (
          <div className="grid lg:grid-cols-2 gap-4">

            <div className="card p-5">
              <h2 className="font-extrabold text-lg">Composition thresholds</h2>

              <p className="text-xs text-slate-500 mt-1 mb-4">
                Configured minimum composition values for this demo.
              </p>

              <div className="overflow-x-auto">
                <table>
                  <thead>
                    <tr>
                      <th>Milk class</th>
                      <th>Fat</th>
                      <th>SNF</th>
                    </tr>
                  </thead>

                  <tbody>
                    <tr>
                      <td>Whole Cow Milk</td>
                      <td>≥ 3.2%</td>
                      <td>≥ 8.3%</td>
                    </tr>
                    <tr>
                      <td>Whole Buffalo Milk</td>
                      <td>≥ 5.0%</td>
                      <td>≥ 9.0%</td>
                    </tr>
                    <tr>
                      <td>Skim Milk</td>
                      <td>≤ 0.5%</td>
                      <td>≥ 8.7%</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="mt-4 rounded-xl bg-amber-50 border border-amber-100 p-3 text-xs leading-relaxed text-amber-900">
                <b>Important:</b> Confirm current product-specific standards and amendments before operational use.
              </div>
            </div>

            <div className="card p-5">
              <h2 className="font-extrabold text-lg">Operational screening rules</h2>

              <p className="text-xs text-slate-500 mt-1 mb-4">
                Illustrative internal QA settings.
              </p>

              {[
                ['Acidity', '0.13–0.17%', 'Internal demo range'],
                ['Antibiotics / hormones', 'Not detected', 'Screening rule'],
                ['Adulterants', 'Absent', 'Screening rule'],
                ['Preservatives / neutralizers', 'Absent', 'Screening rule'],
                ['Synthetic additives', 'Absent', 'Screening rule']
              ].map(x => (
                <div key={x[0]} className="parameter">
                  <div>
                    <b className="text-xs">{x[0]}</b>
                    <div className="text-[10px] text-slate-500">{x[2]}</div>
                  </div>
                  <span className="pill neutral">{x[1]}</span>
                </div>
              ))}

              <p className="text-[10px] text-slate-500 mt-4 leading-relaxed">
                Acidity is an internal demo guardrail, not represented as a universal FSSAI limit. Residue limits depend on substance, method, and applicable regulation.
              </p>
            </div>

            <div className="card p-5 lg:col-span-2">
              <h3 className="font-extrabold mb-2">FSSAI reference</h3>

              <p className="text-xs text-slate-600">
                Food Safety and Standards (Food Products Standards and Food Additives) Regulations, Chapter 2 — Dairy Products and Analogues. Verify current amendments and the applicable milk class.
              </p>

              <a
                className="text-xs text-blue-700 font-bold underline mt-2 inline-block"
                href="https://www.fssai.gov.in/upload/uploadfiles/files/Chapter%202_1_Dairy_products_and_analogues.pdf"
                target="_blank"
                rel="noreferrer"
              >
                Open FSSAI dairy standards PDF ↗
              </a>
            </div>

          </div>
        )}

        <footer className="text-center text-[10px] text-slate-400 py-8">
          MilkSure QC · Demonstration application · Data stored in this browser only
        </footer>

      </main>

      {toast && (
        <div className="fixed right-5 bottom-5 z-50 bg-emerald-950 text-white px-4 py-3 rounded-xl shadow-xl text-sm">
          {toast}
        </div>
      )}

    </div>
  )
}

// ========================================
// BATCH CERTIFICATE
// ========================================

function Certificate({ batch: b }) {
  return (
    <div className="card p-5 sm:p-7" id="certificate">

      <div className="flex justify-between items-start border-b border-slate-100 pb-4 gap-3">

        <div>
          <div className="font-extrabold text-xl text-emerald-900">
            MilkSure <span className="text-emerald-600">QC</span>
          </div>

          <div className="text-[10px] uppercase tracking-widest text-slate-400 mt-1">
            Batch laboratory test summary
          </div>
        </div>

        <div className="text-right">
          <Pill status={b.status} />
          <div className="text-[10px] text-slate-400 mt-2">DEMO CERTIFICATE</div>
        </div>

      </div>

      <div className="grid grid-cols-2 gap-4 py-5 text-xs">

        <div>
          <div className="text-slate-400">Batch number</div>
          <b className="text-sm">{b.batchNumber}</b>
        </div>

        <div>
          <div className="text-slate-400">Test date</div>
          <b>{b.testDate}</b>
        </div>

        <div>
          <div className="text-slate-400">Product</div>
          <b>{b.productType}</b>
        </div>

        <div>
          <div className="text-slate-400">Collection center</div>
          <b>{b.center}</b>
        </div>

      </div>

      <h3 className="font-extrabold text-sm mb-2">Laboratory results</h3>

      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Parameter</th>
              <th>Result</th>
              <th>Acceptance rule</th>
              <th>Status</th>
            </tr>
          </thead>

          <tbody>
            {b.checks.map(c => (
              <tr key={c.name}>
                <td className="font-semibold">{c.name}</td>
                <td>{c.value}</td>
                <td>{c.rule}</td>
                <td>
                  <span className={`pill ${c.ok ? 'pass' : 'fail'}`}>
                    {c.ok ? 'PASS' : 'FAIL'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {b.failed.length ? (
        <div className="mt-4 bg-red-50 text-red-900 rounded-xl p-3 text-xs">
          <b>Failed parameters:</b> {b.failed.map(x => x.name).join(', ')}
          <br />
          <b>Action:</b> {b.action}
        </div>
      ) : (
        <div className="mt-4 bg-emerald-50 text-emerald-900 rounded-xl p-3 text-xs">
          <b>Screening result:</b> All supplied checks passed. This is not by itself an authorization to dispatch.
        </div>
      )}

      <div className="flex flex-wrap justify-between items-center gap-3 mt-5 pt-4 border-t border-slate-100">

        <div className="text-[10px] text-slate-400">
          Generated locally · Not an official FSSAI certificate
        </div>

        <button className="btn btn-green no-print" onClick={() => window.print()}>
          <Printer size={16} /> Download / Print report
        </button>

      </div>

    </div>
  )
}
