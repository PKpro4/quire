import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { PageImage, Renderer } from '../render/renderer'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

export type { Layout } from '../../preload/index'
import type { Layout, Typography } from '../../preload/index'

export interface Source {
  readonly aspect: number // page width / height
  /** Must cover at least sections 0..needSection; may grow later via onLayoutProgress. */
  layout(width: number, height: number, dpr: number, spread: boolean, type: Typography, needSection: number): Promise<Layout>
  render(index: number): Promise<PageImage>
}

/** EPUB, MOBI, FB2, CBZ: typeset and rasterized by the main process. */
export class ReflowSource implements Source {
  readonly aspect = 0.68
  layout(width: number, height: number, dpr: number, spread: boolean, type: Typography, needSection: number) {
    return window.quire.layout(width, height, dpr, spread, type, needSection)
  }
  render(index: number) {
    return window.quire.page(index)
  }
}

export class PdfSource implements Source {
  private size = { w: 1, h: 1 }
  private constructor(private doc: pdfjs.PDFDocumentProxy, readonly aspect: number) {}

  static async open(data: Uint8Array) {
    const doc = await pdfjs.getDocument({ data }).promise
    const vp = (await doc.getPage(1)).getViewport({ scale: 1 })
    return new PdfSource(doc, vp.width / vp.height)
  }

  async layout(width: number, height: number, dpr: number) {
    this.size = { w: Math.round(width * dpr), h: Math.round(height * dpr) }
    const n = this.doc.numPages
    return { run: 0, pageCount: n, sectionStarts: [...Array(n).keys()], complete: true }
  }

  async render(index: number) {
    const page = await this.doc.getPage(index + 1)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: Math.min(this.size.w / base.width, this.size.h / base.height) })
    const tmp = document.createElement('canvas')
    tmp.width = Math.floor(viewport.width)
    tmp.height = Math.floor(viewport.height)
    await page.render({ canvas: tmp, viewport }).promise
    page.cleanup()
    // Centre on a white sheet of exactly the page's pixel size.
    const out = document.createElement('canvas')
    out.width = this.size.w
    out.height = this.size.h
    const ctx = out.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.drawImage(tmp, Math.floor((out.width - tmp.width) / 2), Math.floor((out.height - tmp.height) / 2))
    return out
  }
}

const IDLE_MS = 300
const RETRY_MS = 2000 // a failed page is tried again (a typesetter hiccup must not leave it blank)
const TRIES = 3

/** Page textures around the reading position, loaded nearest-first. */
export class PageStore {
  private tex = new Map<number, WebGLTexture>()
  private stale = new Map<number, WebGLTexture>()
  private edits = 0 // invalidate() count, and when each page was last invalidated
  private edited = new Map<number, number>() // the previous layout's pages, shown until replaced
  private ready: { gen: number; index: number; img: PageImage }[] = []
  private wanted: number[] = []
  private failed = new Set<number>()
  private tries = new Map<number, number>()
  private loading = false
  private gen = 0
  private source: Source | null = null

  constructor(private renderer: Renderer, private onReady: () => void) {}

  /** A new layout. With keepOld, the old pages stay on screen until the new
   *  ones arrive (a live typography change must not flash blank paper);
   *  'shift' moves them to new indices when only the numbering changed. */
  reset(source: Source, keepOld = false, shift = 0) {
    this.gen++
    this.source = source
    this.dropStale()
    if (keepOld) this.stale = new Map([...this.tex].map(([i, t]) => [i + shift, t]))
    else for (const t of this.tex.values()) this.renderer.deleteTexture(t)
    this.tex = new Map()
    this.ready = []
    this.wanted = []
    this.failed.clear()
    this.tries.clear()
  }

  get(index: number) {
    return this.tex.get(index) ?? this.stale.get(index) ?? null
  }

  private dropStale() {
    for (const t of this.stale.values()) this.renderer.deleteTexture(t)
    this.stale.clear()
  }

  /** Indices of the pages on the GPU. */
  loaded() {
    return [...this.tex.keys()]
  }

  /** Draw these pages again (their annotations changed); the old images stay
   *  on screen until the new ones arrive. */
  invalidate(indices: number[]) {
    for (const i of indices) {
      const t = this.tex.get(i)
      if (!t) continue
      this.tex.delete(i)
      const old = this.stale.get(i)
      if (old) this.renderer.deleteTexture(old)
      this.stale.set(i, t)
    }
    this.edits++
    for (const i of indices) this.edited.set(i, this.edits)
    this.ready = this.ready.filter((r) => !indices.includes(r.index))
    this.pump()
  }

  /** Page i of the current layout is on the GPU (not a stand-in from the last one). */
  fresh(i: number) {
    return this.tex.has(i)
  }

  get size() {
    return this.tex.size
  }

  /** Pages to keep, in priority order. Everything else is evicted. */
  want(order: number[]) {
    this.wanted = order
    for (const [i, t] of this.tex) {
      if (!order.includes(i)) {
        this.renderer.deleteTexture(t)
        this.tex.delete(i)
      }
    }
    this.pump()
  }

  allLoaded() {
    return this.wanted.every((i) => this.tex.has(i) || this.failed.has(i))
  }

  /** Upload at most one finished page per frame to keep frames smooth. */
  uploadOne(): boolean {
    const r = this.ready.shift()
    if (!r) return false
    if (r.gen === this.gen && this.wanted.includes(r.index) && !this.tex.has(r.index)) {
      this.tex.set(r.index, this.renderer.createTexture(r.img))
      const old = this.stale.get(r.index)
      if (old) {
        this.renderer.deleteTexture(old)
        this.stale.delete(r.index)
      }
      if (this.allLoaded()) this.dropStale()
    }
    return true
  }

  hasPending() {
    return this.ready.length > 0
  }

  /** While a page is moving (and shortly after), only pages missing from the
   *  screen are loaded: rasterizing in the typesetter competes for the GPU. */
  setMotion(moving: boolean, onScreen: number[]) {
    this.onScreen = onScreen
    if (moving) this.lastMotion = performance.now()
    clearTimeout(this.idleTimer)
    if (!moving) this.idleTimer = window.setTimeout(() => this.pump(), IDLE_MS)
    this.pump()
  }
  private lastMotion = -Infinity
  private idleTimer = 0
  private onScreen: number[] = []

  private async pump() {
    if (this.loading || !this.source) return
    const settled = performance.now() - this.lastMotion >= IDLE_MS
    const candidates = settled ? this.wanted : this.onScreen
    const index = candidates.find((i) => !this.tex.has(i) && !this.failed.has(i) && !this.ready.some((r) => r.index === i && r.gen === this.gen))
    if (index === undefined) return
    this.loading = true
    const gen = this.gen
    const edits = this.edits
    try {
      const img = await this.source.render(index)
      // drawn before an invalidate() of it: drawn with the old annotations
      if (gen === this.gen && !(this.edited.get(index)! > edits)) {
        this.ready.push({ gen, index, img })
        this.onReady()
      }
    } catch (err) {
      console.error(`page ${index} failed`, err)
      if (gen === this.gen) {
        this.failed.add(index)
        const n = (this.tries.get(index) ?? 0) + 1
        this.tries.set(index, n)
        if (n < TRIES)
          setTimeout(() => {
            if (gen !== this.gen) return
            this.failed.delete(index)
            this.pump()
          }, RETRY_MS)
      }
    } finally {
      this.loading = false
    }
    this.pump()
  }
}
