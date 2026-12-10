// What the reader has done to a book: dog-ears, ribbon, paper, wear.
// Everything is keyed by location (section + fraction), so it survives re-layout.
import type { BookState } from '../../preload/index'

const FLUSH_MS = 10_000
const CREASE_MS = (20 * 60_000) / 3 // ~95 % creased after 20 minutes on a spread
const GRIME_TURNS = 5 // ~95 % grimy after 15 turns

export class Marks {
  bookmarks: number[]
  ribbon: number | null // null until placed
  paper: string
  wearOn: boolean
  private wear = new Map<number, { ms: number; turns: number }>()
  private pending = new Map<number, { ms: number; turns: number }>()
  private flushTimer = 0
  /** bumped on every change, so derived data (the stack texture) can be cached */
  version = 0

  constructor(private path: string, s: BookState) {
    this.bookmarks = s.bookmarks
    this.ribbon = s.ribbon
    this.paper = s.paper
    this.wearOn = s.wear
    for (const [b, ms, turns] of s.wearData) this.wear.set(b, { ms, turns })
  }

  private save(patch: Parameters<typeof window.quire.saveBook>[1]) {
    this.version++
    void window.quire.saveBook(this.path, patch)
  }

  /** Bookmarks inside [from, to) (locations of a page and the next one). */
  marked(from: number, to: number) {
    return this.bookmarks.some((b) => b >= from && b < to)
  }
  addBookmark(loc: number) {
    this.bookmarks = [...this.bookmarks, loc].sort((a, b) => a - b)
    this.save({ bookmarks: this.bookmarks })
  }
  removeBookmarks(from: number, to: number) {
    this.bookmarks = this.bookmarks.filter((b) => b < from || b >= to)
    this.save({ bookmarks: this.bookmarks })
  }

  setRibbon(loc: number) {
    this.ribbon = loc
    this.save({ ribbon: loc })
  }
  setPaper(paper: string) {
    this.paper = paper
    this.save({ paper })
  }
  setWearOn(on: boolean) {
    this.wearOn = on
    this.save({ wear: on })
  }

  // ---- wear

  private add(loc: number, ms: number, turns: number) {
    const b = Math.floor(loc * 100)
    for (const m of [this.wear, this.pending]) {
      const w = m.get(b) ?? { ms: 0, turns: 0 }
      w.ms += ms
      w.turns += turns
      m.set(b, w)
    }
    if (turns) this.version++ // reading time only shows at the open spread
    if (!this.flushTimer) this.flushTimer = window.setTimeout(() => this.flush(), FLUSH_MS)
  }
  addReading(loc: number, ms: number) {
    this.add(loc, ms, 0)
  }
  addTurn(loc: number) {
    this.add(loc, 0, 1)
  }

  flush() {
    clearTimeout(this.flushTimer)
    this.flushTimer = 0
    if (!this.pending.size) return
    const rows = [...this.pending].map(([b, w]) => [b, w.ms, w.turns] as [number, number, number])
    this.pending.clear()
    void window.quire.addWear(this.path, rows)
  }

  /** Wear of the page spanning locations [from, to): crease and grime, 0..1. */
  pageWear(from: number, to: number) {
    const b0 = Math.floor(from * 100)
    const b1 = Math.max(b0, Math.floor(to * 100) - 1)
    let ms = 0
    let turns = 0
    for (let b = b0; b <= b1; b++) {
      const w = this.wear.get(b)
      if (w) {
        ms += w.ms
        turns += w.turns
      }
    }
    if (!this.wearOn) return { crease: 0, grime: 0 }
    return { crease: 1 - Math.exp(-ms / CREASE_MS), grime: 1 - Math.exp(-turns / GRIME_TURNS) }
  }
}
