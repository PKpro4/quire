// The books on the shelf: every book file under ~/Books (watched), the books
// of a Calibre library if there is one, and books opened from anywhere else.
// Titles, authors and covers are read once per file version and cached in the
// app's database; the book files themselves are only ever read.
import { nativeImage } from 'electron'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join, posix } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { inflateRawSync } from 'node:zlib'
import type { Db } from './db'

export const BOOK_EXT = /\.(epub|pdf|mobi|azw3?|fb2|fbz|cbz)$/i
const COVER_H = 600 // covers are kept this tall (px)

export type ShelfBook = {
  path: string
  title: string
  author: string
  cover: Uint8Array | null // JPEG
  progress: number | null // 0..1 through the book, null if never opened
  opened: number // last opened (ms since epoch), 0 if never
  size: number // file size, for a guess at its thickness
  pages: number // page count when it was last laid out, 0 if unknown
}
type Meta = { title: string; author: string; cover: Uint8Array | null }

// ---------------------------------------------------------------- zip (EPUB)

/** The entries of a zip archive: name -> [offset of the local header, method, compressed size]. */
function zipEntries(buf: Buffer) {
  const entries = new Map<string, [number, number, number]>()
  // the end-of-central-directory record is in the last 64 KiB
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  if (eocd < 0) return entries
  let p = buf.readUInt32LE(eocd + 16)
  const n = buf.readUInt16LE(eocd + 10)
  for (let k = 0; k < n && buf.readUInt32LE(p) === 0x02014b50; k++) {
    const method = buf.readUInt16LE(p + 10)
    const size = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extra = buf.readUInt16LE(p + 30)
    const comment = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    entries.set(buf.toString('utf8', p + 46, p + 46 + nameLen), [local, method, size])
    p += 46 + nameLen + extra + comment
  }
  return entries
}

function zipRead(buf: Buffer, entries: ReturnType<typeof zipEntries>, name: string): Buffer | null {
  const e = entries.get(name) ?? entries.get(decodeURIComponent(name))
  if (!e) return null
  const [local, method, size] = e
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
  const data = buf.subarray(start, start + size)
  return method === 0 ? data : inflateRawSync(data)
}

const unescape = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim()
const attr = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1] ?? null

function epubMeta(buf: Buffer): Meta | null {
  const entries = zipEntries(buf)
  const container = zipRead(buf, entries, 'META-INF/container.xml')?.toString('utf8')
  const opfPath = container && attr(/<rootfile\b[^>]*>/i.exec(container)?.[0] ?? '', 'full-path')
  const opf = opfPath && zipRead(buf, entries, opfPath)?.toString('utf8')
  if (!opf) return null
  const dc = (name: string) => {
    const m = new RegExp(`<dc:${name}\\b[^>]*>([\\s\\S]*?)</dc:${name}>`, 'i').exec(opf)
    return m ? unescape(m[1]) : ''
  }
  const items = [...opf.matchAll(/<item\b[^>]*>/gi)].map((m) => m[0])
  const coverId = attr(/<meta\b[^>]*name\s*=\s*["']cover["'][^>]*>/i.exec(opf)?.[0] ?? '', 'content')
  const isImage = (t: string) => /^image\//.test(attr(t, 'media-type') ?? '')
  const item =
    items.find((t) => /\bcover-image\b/.test(attr(t, 'properties') ?? '')) ??
    items.find((t) => coverId && attr(t, 'id') === coverId && isImage(t)) ??
    items.find((t) => isImage(t) && /cover/i.test(`${attr(t, 'id')} ${attr(t, 'href')}`))
  const href = item && attr(item, 'href')
  const img = href ? zipRead(buf, entries, posix.join(posix.dirname(opfPath), href)) : null
  return { title: dc('title'), author: dc('creator'), cover: img ? shrink(img) : null }
}

function fb2Meta(text: string): Meta {
  const tag = (name: string, s: string) => new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(s)?.[1] ?? ''
  const info = tag('title-info', text)
  const a = tag('author', info)
  const author = ['first-name', 'last-name'].map((n) => unescape(tag(n, a))).filter(Boolean).join(' ')
  const id = /<coverpage>[\s\S]*?href\s*=\s*["']#([^"']+)/i.exec(info)?.[1]
  const bin = id && new RegExp(`<binary\\b[^>]*id\\s*=\\s*["']${id}["'][^>]*>([\\s\\S]*?)</binary>`, 'i').exec(text)?.[1]
  return { title: unescape(tag('book-title', info)), author, cover: bin ? shrink(Buffer.from(bin, 'base64')) : null }
}

/** A cover image kept small: JPEG, COVER_H tall. */
function shrink(img: Buffer): Uint8Array | null {
  const im = nativeImage.createFromBuffer(img)
  if (im.isEmpty()) return null
  const { height } = im.getSize()
  return new Uint8Array((height > COVER_H ? im.resize({ height: COVER_H, quality: 'best' }) : im).toJPEG(86))
}

/** "pride_and_prejudice-austen" -> "Pride and Prejudice Austen": better than nothing. */
function titleFromName(path: string) {
  const s = basename(path).replace(BOOK_EXT, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim()
  return s.charAt(0).toUpperCase() + s.slice(1)
}

async function readMeta(path: string): Promise<Meta> {
  let m: Meta | null = null
  try {
    if (/\.epub$/i.test(path)) m = epubMeta(await readFile(path))
    else if (/\.fb2$/i.test(path)) m = fb2Meta((await readFile(path)).toString('utf8'))
  } catch {
    // a damaged file still goes on the shelf, under its file name
  }
  return { title: m?.title || titleFromName(path), author: m?.author ?? '', cover: m?.cover ?? null }
}

// ---------------------------------------------------------------- Calibre

type CalibreBook = { path: string; title: string; author: string; coverPath: string | null }
const PREFERRED = ['EPUB', 'AZW3', 'MOBI', 'FB2', 'PDF', 'CBZ']

/** The books of a Calibre library, read from its metadata.db (read-only). */
function calibreBooks(lib: string): CalibreBook[] {
  const file = join(lib, 'metadata.db')
  if (!existsSync(file)) return []
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(file, { readOnly: true })
    const rows = db
      .prepare(
        `SELECT b.id, b.title, b.path, b.has_cover,
           (SELECT group_concat(a.name, ' & ') FROM authors a JOIN books_authors_link l ON a.id = l.author WHERE l.book = b.id) AS author
         FROM books b`,
      )
      .all() as { id: number; title: string; path: string; has_cover: number; author: string | null }[]
    const formats = db.prepare('SELECT book, format, name FROM data').all() as { book: number; format: string; name: string }[]
    const out: CalibreBook[] = []
    for (const r of rows) {
      const f = formats.filter((d) => d.book === r.id && PREFERRED.includes(d.format.toUpperCase()))
      f.sort((a, b) => PREFERRED.indexOf(a.format.toUpperCase()) - PREFERRED.indexOf(b.format.toUpperCase()))
      if (!f[0]) continue
      const dir = join(lib, r.path)
      out.push({
        path: join(dir, `${f[0].name}.${f[0].format.toLowerCase()}`),
        title: r.title,
        author: r.author ?? '',
        coverPath: r.has_cover ? join(dir, 'cover.jpg') : null,
      })
    }
    return out
  } catch {
    return [] // a library Calibre is writing to right now: try again on the next scan
  } finally {
    db?.close()
  }
}

// ---------------------------------------------------------------- the library

async function walk(dir: string, out: string[]) {
  let list
  try {
    list = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of list) {
    if (e.name.startsWith('.')) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) await walk(p, out)
    else if (e.isFile() && BOOK_EXT.test(e.name)) out.push(p)
  }
}

export class Library {
  private watchers: FSWatcher[] = []
  private timer: NodeJS.Timeout | null = null
  private scanning: Promise<ShelfBook[]> | null = null

  constructor(
    private db: Db,
    readonly folder: string, // ~/Books
    readonly calibre: string, // ~/Calibre Library (used if it exists)
    private onChange: () => void,
  ) {}

  /** Watch the folders: a book added, renamed or removed shows up on the shelf. */
  watch() {
    const changed = () => {
      if (this.timer) clearTimeout(this.timer)
      this.timer = setTimeout(() => this.onChange(), 800)
    }
    for (const dir of [this.folder, this.calibre]) {
      if (!existsSync(dir)) continue
      try {
        this.watchers.push(watch(dir, { recursive: true }, changed))
      } catch {
        // the folder went away: it is scanned again when the shelf opens
      }
    }
  }

  /** Every book, with what the shelf needs to show it. Concurrent calls share one scan. */
  books(): Promise<ShelfBook[]> {
    this.scanning ??= this.scan().finally(() => (this.scanning = null))
    return this.scanning
  }

  private async scan(): Promise<ShelfBook[]> {
    const files: string[] = []
    await walk(this.folder, files)
    const fromCalibre = new Map(calibreBooks(this.calibre).map((b) => [b.path, b]))
    const opened = this.db.readBooks()
    const paths = new Set([...files, ...fromCalibre.keys(), ...opened.keys()])
    const out: ShelfBook[] = []
    for (const path of paths) {
      if (!BOOK_EXT.test(path)) continue
      let st
      try {
        st = await stat(path)
      } catch {
        continue // opened once, since moved or deleted
      }
      let meta = this.db.libraryMeta(path, st.mtimeMs, st.size)
      if (!meta) {
        const cal = fromCalibre.get(path)
        if (cal) {
          const cover = cal.coverPath && existsSync(cal.coverPath) ? shrink(await readFile(cal.coverPath)) : null
          meta = { title: cal.title, author: cal.author, cover: cover ?? (await readMeta(path)).cover }
        } else meta = await readMeta(path)
        this.db.putLibraryMeta(path, st.mtimeMs, st.size, meta)
      }
      const r = opened.get(path)
      out.push({ path, ...meta, progress: r?.progress ?? null, opened: r?.opened ?? 0, size: st.size, pages: r?.pages ?? 0 })
    }
    return out
  }

  close() {
    for (const w of this.watchers) w.close()
  }
}

export const libraryDirs = (home: string) => ({ folder: join(home, 'Books'), calibre: join(home, 'Calibre Library') })
