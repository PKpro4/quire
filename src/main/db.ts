// Per-book reading state in SQLite. The user's book files are never touched.
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync } from 'node:fs'

export type BookState = {
  loc: number | null
  paper: string
  wear: boolean
  ribbon: number | null // null until the reader places it
  bookmarks: number[]
  /** [bucket, read ms, turns]; bucket = floor(loc * 100) */
  wearData: [number, number, number][]
  annotations: Annotation[]
}
/** A highlight (with an optional typed note) or a pen stroke. Anchored by
 *  section and non-whitespace character offset, which survive re-typesetting
 *  (the typesetter splits and wraps text nodes, so DOM paths would not). */
export type Annotation = {
  id: string
  kind: 'highlight' | 'ink'
  section: number
  start: number
  end: number // highlights: exclusive; ink: = start
  color: string
  note: string // typed note on a highlight ('' = none)
  text: string // the highlighted words, for export
  /** ink: pen points relative to the anchor, x y pressure triples in CSS px;
   *  'side' says whether x counts from the anchor character or a column edge */
  ink: { side: 'text' | 'left' | 'right'; pts: number[] } | null
  created: number
}
export type BookPatch = Partial<Pick<BookState, 'loc' | 'paper' | 'wear' | 'ribbon' | 'bookmarks'>> & {
  progress?: number // 0..1 through the book, for the shelf
  pages?: number // page count of the current layout, for the book's thickness on the shelf
}

export class Db {
  private db: DatabaseSync

  /** path ':memory:' for test runs. 'legacyJson' is the Phase 1 state.json. */
  constructor(path: string, legacyJson?: string) {
    const fresh = path === ':memory:' || !existsSync(path)
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS books (
        path TEXT PRIMARY KEY, loc REAL, paper TEXT, wear INTEGER, ribbon REAL,
        bookmarks TEXT NOT NULL DEFAULT '[]');
      CREATE TABLE IF NOT EXISTS annotations (
        id TEXT PRIMARY KEY, path TEXT NOT NULL, kind TEXT NOT NULL, section INTEGER NOT NULL,
        start INTEGER NOT NULL, "end" INTEGER NOT NULL, color TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL DEFAULT '', ink TEXT, created REAL NOT NULL);
      CREATE INDEX IF NOT EXISTS annotations_path ON annotations (path);
      CREATE TABLE IF NOT EXISTS library (
        path TEXT PRIMARY KEY, mtime REAL NOT NULL, size INTEGER NOT NULL,
        title TEXT NOT NULL, author TEXT NOT NULL, cover BLOB);
      CREATE TABLE IF NOT EXISTS wear (
        path TEXT, bucket INTEGER, read_ms REAL NOT NULL DEFAULT 0, turns INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (path, bucket));
    `)
    // columns added after Phase 5
    const cols = new Set((this.db.prepare('PRAGMA table_info(books)').all() as { name: string }[]).map((c) => c.name))
    for (const [c, type] of [['progress', 'REAL'], ['opened', 'REAL'], ['pages', 'INTEGER']])
      if (!cols.has(c)) this.db.exec(`ALTER TABLE books ADD COLUMN ${c} ${type}`)
    if (fresh && legacyJson && existsSync(legacyJson)) {
      try {
        const old = JSON.parse(readFileSync(legacyJson, 'utf8')) as { lastBook?: string; positions?: Record<string, number> }
        for (const [p, loc] of Object.entries(old.positions ?? {})) this.save(p, { loc })
        if (old.lastBook) this.setMeta('lastBook', old.lastBook)
      } catch {
        // unreadable old state: start empty
      }
    }
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
    return row?.value ?? null
  }
  setMeta(key: string, value: string) {
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
  }

  /** New books start with the paper and wear setting chosen last. */
  load(path: string): BookState {
    const row = this.db.prepare('SELECT * FROM books WHERE path = ?').get(path) as
      | { loc: number | null; paper: string | null; wear: number | null; ribbon: number | null; bookmarks: string }
      | undefined
    const wearData = this.db
      .prepare('SELECT bucket, read_ms, turns FROM wear WHERE path = ?')
      .all(path)
      .map((r) => [r.bucket, r.read_ms, r.turns] as [number, number, number])
    return {
      loc: row?.loc ?? null,
      paper: row?.paper ?? this.getMeta('paper') ?? 'cream',
      wear: (row?.wear ?? Number(this.getMeta('wear') ?? 1)) !== 0,
      ribbon: row?.ribbon ?? null,
      bookmarks: row ? JSON.parse(row.bookmarks) : [],
      wearData,
      annotations: this.annotations(path),
    }
  }

  annotations(path: string): Annotation[] {
    return this.db
      .prepare('SELECT * FROM annotations WHERE path = ? ORDER BY section, start, created')
      .all(path)
      .map((r) => ({
        id: r.id as string,
        kind: r.kind as Annotation['kind'],
        section: r.section as number,
        start: r.start as number,
        end: r.end as number,
        color: r.color as string,
        note: r.note as string,
        text: r.text as string,
        ink: r.ink ? JSON.parse(r.ink as string) : null,
        created: r.created as number,
      }))
  }

  putAnnotation(path: string, a: Annotation) {
    this.db
      .prepare(
        `INSERT INTO annotations (id, path, kind, section, start, "end", color, note, text, ink, created)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET section = excluded.section, start = excluded.start, "end" = excluded."end",
           color = excluded.color, note = excluded.note, text = excluded.text, ink = excluded.ink`,
      )
      .run(a.id, path, a.kind, a.section, a.start, a.end, a.color, a.note, a.text, a.ink ? JSON.stringify(a.ink) : null, a.created)
  }

  deleteAnnotation(id: string) {
    this.db.prepare('DELETE FROM annotations WHERE id = ?').run(id)
  }

  save(path: string, patch: BookPatch) {
    this.db.prepare('INSERT INTO books (path) VALUES (?) ON CONFLICT(path) DO NOTHING').run(path)
    const cols: Record<string, string | number | null> = {}
    if (patch.loc !== undefined && patch.loc !== null) cols.loc = patch.loc
    if (patch.ribbon !== undefined) cols.ribbon = patch.ribbon
    if (patch.progress !== undefined) cols.progress = patch.progress
    if (patch.pages) cols.pages = patch.pages
    if (patch.bookmarks) cols.bookmarks = JSON.stringify(patch.bookmarks)
    if (patch.paper) {
      cols.paper = patch.paper
      this.setMeta('paper', patch.paper)
    }
    if (patch.wear !== undefined) {
      cols.wear = patch.wear ? 1 : 0
      this.setMeta('wear', String(cols.wear))
    }
    const keys = Object.keys(cols)
    if (keys.length)
      this.db.prepare(`UPDATE books SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE path = ?`).run(...keys.map((k) => cols[k]), path)
  }

  /** The book was opened just now (the shelf puts recent books first). */
  opened(path: string) {
    this.db.prepare('INSERT INTO books (path, opened) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET opened = excluded.opened').run(path, Date.now())
  }

  /** Every book ever opened: path -> how far, when, how many pages. */
  readBooks() {
    const rows = this.db.prepare('SELECT path, progress, opened, pages FROM books').all() as {
      path: string
      progress: number | null
      opened: number | null
      pages: number | null
    }[]
    return new Map(rows.map((r) => [r.path, { progress: r.progress, opened: r.opened ?? 0, pages: r.pages ?? 0 }]))
  }

  /** Cached title, author and cover, if the file hasn't changed since. */
  libraryMeta(path: string, mtime: number, size: number) {
    const r = this.db.prepare('SELECT title, author, cover FROM library WHERE path = ? AND mtime = ? AND size = ?').get(path, mtime, size) as
      | { title: string; author: string; cover: Uint8Array | null }
      | undefined
    return r ? { title: r.title, author: r.author, cover: r.cover } : null
  }
  putLibraryMeta(path: string, mtime: number, size: number, m: { title: string; author: string; cover: Uint8Array | null }) {
    this.db
      .prepare(
        `INSERT INTO library (path, mtime, size, title, author, cover) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET mtime = excluded.mtime, size = excluded.size, title = excluded.title, author = excluded.author, cover = excluded.cover`,
      )
      .run(path, mtime, size, m.title, m.author, m.cover)
  }

  addWear(path: string, rows: [number, number, number][]) {
    const st = this.db.prepare(
      `INSERT INTO wear (path, bucket, read_ms, turns) VALUES (?, ?, ?, ?)
       ON CONFLICT(path, bucket) DO UPDATE SET read_ms = read_ms + excluded.read_ms, turns = turns + excluded.turns`,
    )
    this.db.exec('BEGIN')
    for (const [b, ms, t] of rows) st.run(path, b, ms, t)
    this.db.exec('COMMIT')
  }
}
