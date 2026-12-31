// A small in-memory stand-in for the Supabase client, for tests that care about
// what ends up in the tables and the bucket rather than which calls were made.
// It keeps the two limits that hide bugs in real use: a query returns at most
// 1,000 rows, and a storage listing returns one page at a time.

type Row = Record<string, unknown>
type DbError = { code?: string; message: string }
type Operation = 'select' | 'insert' | 'update' | 'upsert' | 'delete'

const MAX_ROWS = 1000

export interface FakeFile {
  created_at?: string
  bytes?: Uint8Array
}

export interface FakeSupabaseOptions {
  tables?: Record<string, Row[]>
  files?: Record<string, FakeFile>
  /** Return an error to make that table operation fail. */
  failOn?: (table: string, op: Operation) => DbError | null
  /** Return an error to refuse a new row, like a unique index or a trigger. */
  refuseInsert?: (table: string, row: Row, existing: Row[]) => DbError | null
  failRemove?: boolean
  failUpload?: boolean
  /** Database functions by name; each may change the tables. */
  rpc?: Record<string, (args: Row) => unknown>
}

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0
  return String(a) < String(b) ? -1 : 1
}

class FakeQuery implements PromiseLike<{ data: unknown; error: DbError | null; count: number | null }> {
  private filters: ((row: Row) => boolean)[] = []
  private orders: { column: string; ascending: boolean }[] = []
  private from = 0
  private size = MAX_ROWS
  private op: Operation = 'select'
  private payload: Row[] = []
  private conflictColumns: string[] = []
  private ignoreDuplicates = false
  private countOnly = false
  private one: 'single' | 'maybeSingle' | null = null

  constructor(
    private readonly tables: Record<string, Row[]>,
    private readonly table: string,
    private readonly failOn: FakeSupabaseOptions['failOn'],
    private readonly nextId: () => string,
    private readonly refuseInsert: FakeSupabaseOptions['refuseInsert']
  ) {}

  select(_columns?: string, opts?: { count?: string; head?: boolean }) {
    this.countOnly = Boolean(opts?.head)
    return this
  }
  insert(rows: Row | Row[]) {
    this.op = 'insert'
    this.payload = Array.isArray(rows) ? rows : [rows]
    return this
  }
  upsert(rows: Row | Row[], opts: { onConflict: string; ignoreDuplicates?: boolean }) {
    this.op = 'upsert'
    this.payload = Array.isArray(rows) ? rows : [rows]
    this.conflictColumns = opts.onConflict.split(',')
    this.ignoreDuplicates = Boolean(opts.ignoreDuplicates)
    return this
  }
  update(patch: Row) {
    this.op = 'update'
    this.payload = [patch]
    return this
  }
  delete() {
    this.op = 'delete'
    return this
  }

  private where(test: (row: Row) => boolean) {
    this.filters.push(test)
    return this
  }
  eq(column: string, value: unknown) {
    return this.where((r) => r[column] === value)
  }
  neq(column: string, value: unknown) {
    return this.where((r) => r[column] !== value)
  }
  /** Only the "is not null" form, the one the app uses. */
  not(column: string, _operator: 'is', _value: null) {
    return this.where((r) => (r[column] ?? null) !== null)
  }
  is(column: string, value: null) {
    return this.where((r) => (r[column] ?? null) === value)
  }
  in(column: string, values: unknown[]) {
    return this.where((r) => values.includes(r[column]))
  }
  gte(column: string, value: unknown) {
    return this.where((r) => compare(r[column], value) >= 0)
  }
  lt(column: string, value: unknown) {
    return this.where((r) => compare(r[column], value) < 0)
  }
  lte(column: string, value: unknown) {
    return this.where((r) => compare(r[column], value) <= 0)
  }
  /** Case-insensitive match on the whole value; `\_` and `\%` are literal. */
  ilike(column: string, pattern: string) {
    const source = pattern
      .replace(/[.*+?^${}()|[\]]/g, '\\$&')
      .replace(/(^|[^\\])%/g, '$1.*')
      .replace(/(^|[^\\])_/g, '$1.')
    const re = new RegExp(`^${source}$`, 'i')
    return this.where((r) => typeof r[column] === 'string' && re.test(r[column] as string))
  }

  order(column: string, opts?: { ascending?: boolean }) {
    this.orders.push({ column, ascending: opts?.ascending ?? true })
    return this
  }
  limit(n: number) {
    this.size = Math.min(n, MAX_ROWS)
    return this
  }
  range(from: number, to: number) {
    this.from = from
    this.size = Math.min(to - from + 1, MAX_ROWS)
    return this
  }
  single() {
    this.one = 'single'
    return this
  }
  maybeSingle() {
    this.one = 'maybeSingle'
    return this
  }

  private run(): { data: unknown; error: DbError | null; count: number | null } {
    const failure = this.failOn?.(this.table, this.op) ?? null
    if (failure) return { data: null, error: failure, count: null }

    const rows = (this.tables[this.table] ??= [])
    const matches = (r: Row) => this.filters.every((test) => test(r))
    let result: Row[] = []

    if (this.op === 'insert') {
      for (const row of this.payload) {
        const refused = this.refuseInsert?.(this.table, row, rows)
        if (refused) return { data: null, error: refused, count: null }
      }
      result = this.payload.map((r) => ({ id: this.nextId(), ...r }))
      rows.push(...result)
    } else if (this.op === 'upsert') {
      for (const incoming of this.payload) {
        const existing = rows.find((r) =>
          this.conflictColumns.every((column) => r[column] === incoming[column])
        )
        if (existing) {
          if (this.ignoreDuplicates) continue
          Object.assign(existing, incoming)
          result.push(existing)
        } else {
          const created = { id: this.nextId(), ...incoming }
          rows.push(created)
          result.push(created)
        }
      }
    } else if (this.op === 'update') {
      result = rows.filter(matches)
      for (const r of result) Object.assign(r, this.payload[0])
    } else if (this.op === 'delete') {
      result = rows.filter(matches)
      this.tables[this.table] = rows.filter((r) => !matches(r))
    } else {
      result = rows.filter(matches)
      const count = result.length
      if (this.countOnly) return { data: null, error: null, count }
      result.sort((a, b) => {
        for (const { column, ascending } of this.orders) {
          const diff = compare(a[column], b[column])
          if (diff !== 0) return ascending ? diff : -diff
        }
        return 0
      })
      result = result.slice(this.from, this.from + this.size)
    }

    // Copies, like a real answer: a later write must not change what was read.
    result = result.map((r) => structuredClone(r))

    if (this.one === 'single' && result.length !== 1) {
      return { data: null, error: { code: 'PGRST116', message: 'Expected one row' }, count: null }
    }
    return { data: this.one ? (result[0] ?? null) : result, error: null, count: null }
  }

  then<A, B>(
    onfulfilled?: ((value: { data: unknown; error: DbError | null; count: number | null }) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null
  ): PromiseLike<A | B> {
    return Promise.resolve(this.run()).then(onfulfilled, onrejected)
  }
}

export function createFakeSupabase(opts: FakeSupabaseOptions = {}) {
  const tables = opts.tables ?? {}
  const files = new Map(Object.entries(opts.files ?? {}))
  let seq = 0

  const client = {
    from: (table: string) =>
      new FakeQuery(tables, table, opts.failOn, () => `fake-${++seq}`, opts.refuseInsert),
    rpc: async (name: string, args: Row) => {
      const fn = opts.rpc?.[name]
      return fn
        ? { data: fn(args), error: null }
        : { data: null, error: { code: 'PGRST202', message: `No function ${name}` } }
    },
    storage: {
      from: () => ({
        list: async (prefix: string, { limit = 100, offset = 0 } = {}) => {
          const names = new Map<string, FakeFile>()
          for (const [path, file] of files) {
            if (!path.startsWith(`${prefix}/`)) continue
            const [name, ...rest] = path.slice(prefix.length + 1).split('/')
            names.set(name, rest.length > 0 ? {} : file)
          }
          const page = Array.from(names, ([name, file]) => ({ name, created_at: file.created_at }))
            .sort((a, b) => compare(a.name, b.name))
            .slice(offset, offset + limit)
          return { data: page, error: null }
        },
        remove: async (paths: string[]) => {
          if (opts.failRemove) return { data: null, error: { message: 'storage is down' } }
          for (const path of paths) files.delete(path)
          return { data: paths, error: null }
        },
        upload: async (path: string, bytes: Uint8Array) => {
          if (opts.failUpload) return { data: null, error: { message: 'storage is down' } }
          files.set(path, { created_at: new Date().toISOString(), bytes })
          return { data: { path }, error: null }
        },
        createSignedUrl: async (path: string, seconds: number) => ({
          data: { signedUrl: `https://files.test/${path}?seconds=${seconds}` },
          error: null,
        }),
        download: async (path: string) => {
          const file = files.get(path)
          return file
            ? { data: new Blob([(file.bytes ?? new Uint8Array()) as BlobPart]), error: null }
            : { data: null, error: { message: 'not found' } }
        },
      }),
    },
  }

  return {
    // The routes and helpers only use the calls above.
    client: client as never,
    rows: (table: string) => (tables[table] ??= []),
    filePaths: () => Array.from(files.keys()).sort(),
  }
}
