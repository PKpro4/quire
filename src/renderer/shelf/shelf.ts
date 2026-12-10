// The bookshelf: shows the library, pans sideways (drag, wheel, arrow keys),
// and a tapped book slides out and turns to show its cover; tapping it again
// (or "Read") opens it. Books being read face out on the top shelf open at once.
import type { ShelfBook } from '../../preload/index'
import type { Tilt } from '../tilt'
import { coverCanvas, hash, lookOf, spineCanvas, type Look } from './art'
import { boxModel, modelOf, ShelfGL, type Item, type Light } from './gl'
import { layOut, type Placed, type Shelves } from './layout'

export type ShelfHost = {
  light(t: number): Light
  tilt: Tilt
  /** open this book; resolves once it is on the desk */
  open(path: string): Promise<void>
  /** back to the book that was open */
  close(): void
  sound(name: 'slide-out' | 'slide-in' | 'open'): void
}

type Art = { look?: Look; spine?: WebGLTexture; cover?: WebGLTexture; busy?: boolean; used: number }

const SPINE_H = 512
const COVER_H = 768
const MAX_SPINES = 240 // textures kept; the rest are made again when panned back into view
const MAX_COVERS = 16

/** Width / height of a JPEG from its SOF marker, without decoding it. */
function jpegAspect(b: Uint8Array): number | null {
  let i = 2
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null
    const m = b[i + 1]
    const len = (b[i + 2] << 8) | b[i + 3]
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const h = (b[i + 5] << 8) | b[i + 6]
      const w = (b[i + 7] << 8) | b[i + 8]
      return w && h ? h / w : null
    }
    i += 2 + len
  }
  return null
}

const ease = (a: number, b: number, t: number) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return x * x * (3 - 2 * x)
}

export class Shelf {
  visible = false
  private gl: ShelfGL
  private books: ShelfBook[] = []
  private shelves: Shelves | null = null
  private art = new Map<string, Art>()
  private view = { w: 1, h: 1, dpr: 1 }
  pan = 0
  private vel = 0 // px/s while gliding after a fling
  private ptr: { id: number; x: number; y: number; pan: number; moved: boolean; samples: { t: number; x: number }[] } | null = null
  private sel: { p: Placed; t: number; target: 0 | 1 } | null = null
  private raf = 0
  private last = 0
  private opening = false
  private frames = 0
  readonly card = document.getElementById('shelf-card') as HTMLDivElement
  private empty = document.getElementById('shelf-empty') as HTMLDivElement

  constructor(
    readonly canvas: HTMLCanvasElement,
    private host: ShelfHost,
  ) {
    this.gl = new ShelfGL(canvas)
    canvas.addEventListener('pointerdown', (e) => this.down(e))
    canvas.addEventListener('pointermove', (e) => this.move(e))
    canvas.addEventListener('pointerup', (e) => this.up(e))
    canvas.addEventListener('pointercancel', (e) => this.up(e))
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.view.w : 1
        this.panTo(this.pan + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * unit)
        this.vel = 0
      },
      { passive: false },
    )
  }

  get count() {
    return this.books.length
  }
  get frameCount() {
    return this.frames
  }
  get layout() {
    return this.shelves
  }
  get selected() {
    return this.sel?.target === 1 ? this.sel.p.book.path : null
  }

  async show() {
    this.visible = true
    this.canvas.hidden = false
    this.opening = false
    await this.refresh()
  }

  hide() {
    this.visible = false
    this.canvas.hidden = true
    this.card.hidden = true
    this.empty.hidden = true
    this.sel = null
    this.ptr = null
    // covers are big: let them go; spines are kept for next time
    for (const a of this.art.values())
      if (a.cover) {
        this.gl.deleteTexture(a.cover)
        a.cover = undefined
      }
  }

  /** Read the library again (on show, and when a watched folder changes). */
  async refresh() {
    const list = await window.quire.libraryBooks()
    if (!this.visible) return
    this.books = list
    // a changed book (new cover, new title) gets new art
    for (const [path, a] of this.art)
      if (!list.some((b) => b.path === path)) {
        if (a.spine) this.gl.deleteTexture(a.spine)
        if (a.cover) this.gl.deleteTexture(a.cover)
        this.art.delete(path)
      }
    this.relayout()
  }

  resize(w: number, h: number, dpr: number) {
    this.view = { w, h, dpr }
    this.gl.resize(w, h, dpr)
    if (this.visible) this.relayout()
  }

  private relayout() {
    const aspects = new Map<string, number>()
    for (const b of this.books) {
      const a = b.cover && jpegAspect(b.cover)
      if (a) aspects.set(b.path, a)
    }
    const old = this.shelves
    this.shelves = layOut(this.books, this.view, aspects)
    // sizes changed: spines are redrawn at their new proportions
    if (old && (old.rowH !== this.shelves.rowH || old.books.length !== this.shelves.books.length))
      for (const a of this.art.values())
        if (a.spine) {
          this.gl.deleteTexture(a.spine)
          a.spine = undefined
        }
    if (this.sel) this.sel = null
    this.card.hidden = true
    this.empty.hidden = this.books.length > 0
    this.panTo(this.pan)
    this.requestDraw()
  }

  private panTo(x: number) {
    const max = Math.max(0, (this.shelves?.width ?? 0) - this.view.w)
    // a narrow case stands in the middle of the room
    this.pan = max === 0 ? ((this.shelves?.width ?? 0) - this.view.w) / 2 : Math.min(max, Math.max(0, x))
    if (this.sel) this.putBack()
    this.requestDraw()
  }

  /** Arrow keys: a shelf's width at a time. */
  step(dir: 1 | -1) {
    this.vel = dir * this.view.w * 2.4
    this.requestDraw()
  }

  requestDraw() {
    if (!this.raf && this.visible) this.raf = requestAnimationFrame((t) => this.frame(t))
  }

  // ---------------------------------------------------------------- input

  private down(e: PointerEvent) {
    if (this.ptr || this.opening) return
    this.ptr = { id: e.pointerId, x: e.clientX, y: e.clientY, pan: this.pan, moved: false, samples: [{ t: e.timeStamp, x: e.clientX }] }
    this.vel = 0
    try {
      this.canvas.setPointerCapture(e.pointerId)
    } catch {
      // synthetic pointers (self-test)
    }
  }

  private move(e: PointerEvent) {
    const p = this.ptr
    if (!p || p.id !== e.pointerId) return
    const dx = e.clientX - p.x
    if (!p.moved && Math.hypot(dx, e.clientY - p.y) < 8) return
    p.moved = true
    this.panTo(p.pan - dx)
    p.samples.push({ t: e.timeStamp, x: e.clientX })
    while (p.samples.length > 2 && e.timeStamp - p.samples[0].t > 90) p.samples.shift()
  }

  private up(e: PointerEvent) {
    const p = this.ptr
    if (!p || p.id !== e.pointerId) return
    this.ptr = null
    if (p.moved) {
      const a = p.samples[0]
      const b = p.samples[p.samples.length - 1]
      const dt = (b.t - a.t) / 1000
      if (dt > 0.01 && e.timeStamp - b.t < 80) this.vel = -(b.x - a.x) / dt
      this.requestDraw()
    } else if (e.type === 'pointerup') this.tap(e.clientX, e.clientY)
  }

  /** Open the pulled-out book, or the face-out one tapped. */
  async openSelected() {
    const path = this.selected
    if (path) await this.openBook(path)
  }

  tap(x: number, y: number) {
    const hit = this.pick(x, y)
    if (!hit) {
      if (this.sel) this.putBack()
      return
    }
    if (hit.face || this.sel?.p === hit) void this.openBook(hit.book.path)
    else {
      if (this.sel) this.putBack()
      this.sel = { p: hit, t: 0, target: 1 }
      this.host.sound('slide-out')
      this.requestDraw()
    }
  }

  private putBack() {
    if (!this.sel || this.sel.target === 0) return
    this.sel.target = 0
    this.card.hidden = true
    this.host.sound('slide-in')
    this.requestDraw()
  }

  private async openBook(path: string) {
    if (this.opening) return
    this.opening = true
    this.card.querySelector('.read')?.replaceChildren('Opening…')
    this.host.sound('open')
    try {
      await this.host.open(path)
    } finally {
      this.opening = false
    }
  }

  /** The book under a screen point: a ray from the eye through it, tested against each book's box. */
  private pick(sx: number, sy: number): Placed | null {
    const s = this.shelves
    if (!s) return null
    const camD = Math.max(this.view.w, this.view.h) * 2.2
    const O = [this.pan + this.view.w / 2, this.view.h / 2, camD]
    const D = [sx - this.view.w / 2, sy - this.view.h / 2, -camD]
    let best: Placed | null = null
    let bestT = Infinity
    for (const p of s.books) {
      const { pos, size, yaw, pitch } = this.transform(p)
      // into the box's frame: undo the lean, then the turn
      const [cy, sy_, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)]
      const inv = (v: number[]) => {
        const a = [v[0], v[1] * cp + v[2] * sp, -v[1] * sp + v[2] * cp]
        return [a[0] * cy - a[2] * sy_, a[1], a[0] * sy_ + a[2] * cy]
      }
      const o = inv([O[0] - pos[0], O[1] - pos[1], O[2] - pos[2]])
      const d = inv(D)
      let t0 = -Infinity
      let t1 = Infinity
      for (let k = 0; k < 3; k++) {
        const h = size[k] / 2
        if (Math.abs(d[k]) < 1e-9) {
          if (Math.abs(o[k]) > h) t0 = Infinity
          continue
        }
        const a = (-h - o[k]) / d[k]
        const b = (h - o[k]) / d[k]
        t0 = Math.max(t0, Math.min(a, b))
        t1 = Math.min(t1, Math.max(a, b))
      }
      if (t0 <= t1 && t0 > 0 && t0 < bestT) {
        bestT = t0
        best = p
      }
    }
    return best
  }

  // ---------------------------------------------------------------- drawing

  /** Where a book is drawn: its place, or on its way out of the shelf. */
  private transform(p: Placed) {
    let pos = p.pos
    let yaw = p.yaw
    if (this.sel?.p === p) {
      const t = this.sel.t
      const out = ease(0, 0.55, t)
      const turn = ease(0.35, 1, t)
      // out of the row, lifted a little (held, not sliding on the board), then turned to show the cover
      pos = [p.pos[0] + (p.W / 2) * turn, p.pos[1] - p.H * 0.1 * out, p.pos[2] + out * (p.W * 0.75 + 16)]
      yaw = -Math.PI / 2 * turn
    }
    return { pos, size: [p.T, p.H, p.W], yaw, pitch: p.pitch }
  }

  /** Make missing art for books in view, a few at a time. */
  private makeArt(inView: Placed[]) {
    let started = 0
    const now = performance.now()
    for (const p of inView) {
      const a = this.art.get(p.book.path) ?? { used: now }
      this.art.set(p.book.path, a)
      a.used = now
      const wantCover = p.face || this.sel?.p === p
      if (a.busy || (a.spine && (a.cover || !wantCover))) continue
      if (started++ >= 3) break
      a.busy = true
      void this.paint(p, a, wantCover).finally(() => {
        a.busy = false
        this.requestDraw()
      })
    }
    // forget art that hasn't been in view for a while
    const spines = [...this.art.entries()].filter(([, a]) => a.spine).sort((x, y) => x[1].used - y[1].used)
    for (const [, a] of spines.slice(0, Math.max(0, spines.length - MAX_SPINES))) {
      this.gl.deleteTexture(a.spine!)
      a.spine = undefined
    }
    const covers = [...this.art.values()].filter((a) => a.cover).sort((x, y) => x.used - y.used)
    for (const a of covers.slice(0, Math.max(0, covers.length - MAX_COVERS))) {
      this.gl.deleteTexture(a.cover!)
      a.cover = undefined
    }
  }

  private async paint(p: Placed, a: Art, wantCover: boolean) {
    const blob = p.book.cover ? new Blob([p.book.cover as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }) : null
    if (!a.look) {
      const tiny = blob ? await createImageBitmap(blob, { resizeWidth: 8, resizeHeight: 8 }).catch(() => null) : null
      a.look = lookOf(p.book, tiny)
      tiny?.close()
    }
    if (!a.spine) {
      const h = Math.round(SPINE_H)
      const w = Math.max(12, Math.round((h * p.T) / p.H))
      a.spine = this.gl.texture(spineCanvas(p.book, a.look, w, h))
    }
    if (wantCover && !a.cover) {
      const pic = blob ? await createImageBitmap(blob).catch(() => null) : null
      const h = COVER_H
      a.cover = this.gl.texture(coverCanvas(p.book, a.look, pic, Math.round(h / p.aspect), h))
      pic?.close()
    }
  }

  private frame(now: number) {
    this.raf = 0
    if (!this.visible || !this.shelves) return
    const s = this.shelves
    const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : 1 / 60
    let moving = false
    // gliding after a fling
    if (Math.abs(this.vel) > 5) {
      const before = this.pan
      this.panTo(this.pan + this.vel * dt)
      this.vel *= Math.exp(-dt * 3.2)
      if (this.pan === before) this.vel = 0
      moving = true
    } else this.vel = 0
    // the selected book sliding out or back
    if (this.sel) {
      const k = 1 - Math.exp(-dt * 7)
      this.sel.t += (this.sel.target - this.sel.t) * k
      if (Math.abs(this.sel.target - this.sel.t) < 0.002) {
        this.sel.t = this.sel.target
        if (this.sel.target === 0) this.sel = null
        else this.showCard(this.sel.p)
      } else moving = true
    }
    const tilting = this.host.tilt.step(dt)
    const light = this.host.light(now / 1000)

    const margin = s.rowH
    const inView = s.books.filter((p) => p.pos[0] + p.W > this.pan - margin && p.pos[0] - p.W < this.pan + this.view.w + margin)
    this.makeArt(inView)
    const items: Item[] = [{ ...boxModel(s.back), size: [s.back.w, s.back.h, s.back.d], kind: 2 }]
    for (const b of s.wood) items.push({ ...boxModel(b), size: [b.w, b.h, b.d], kind: b.w > b.h ? 0 : 1 })
    for (const p of inView) {
      const t = this.transform(p)
      const a = this.art.get(p.book.path)
      items.push({
        ...modelOf(t.pos, t.size, t.yaw, t.pitch),
        size: t.size as [number, number, number],
        kind: 3,
        cloth: a?.look ? rgb(a.look.cloth) : rgb('#3a2a20'),
        spine: a?.spine ?? null,
        cover: a?.cover ?? null,
        seed: hash(p.book.path),
      })
    }
    this.gl.draw({ pan: this.pan, tilt: this.host.tilt.value, light, items, depth: s.depth })
    this.frames++
    if (moving || tilting || light.flicker) this.requestDraw()
    this.last = moving || tilting ? now : 0
  }

  private showCard(p: Placed) {
    const b = p.book
    const c = this.card
    const pct = b.progress === null ? null : Math.round(b.progress * 100)
    c.replaceChildren()
    const add = (cls: string, text: string, tag = 'div') => {
      const el = document.createElement(tag)
      el.className = cls
      el.textContent = text
      c.append(el)
      return el
    }
    add('title', b.title)
    if (b.author) add('author', b.author)
    add('progress', pct === null ? 'Not opened yet' : pct >= 99 ? 'Finished' : `${pct}% read`)
    const read = add('read', pct === null ? 'Start reading' : 'Read', 'button')
    read.onclick = () => void this.openBook(b.path)
    c.hidden = false
    // beside the book, on whichever side has room
    const r = c.getBoundingClientRect()
    const camD = Math.max(this.view.w, this.view.h) * 2.2
    const { pos } = this.transform(p)
    const w = 1 - pos[2] / camD
    const sx = this.view.w / 2 + (pos[0] - this.pan - this.view.w / 2) / w
    const half = p.W / 2 / w + 18
    const left = sx + half + r.width < this.view.w - 12 ? sx + half : sx - half - r.width
    c.style.left = `${Math.max(12, left)}px`
    c.style.top = `${Math.min(this.view.h - r.height - 12, Math.max(12, this.view.h / 2 + (pos[1] - this.view.h / 2) / w - r.height / 2))}px`
  }
}

function rgb(css: string): number[] {
  const m = /rgb\((\d+),\s*(\d+),\s*(\d+)/.exec(css)
  if (m) return [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255]
  const h = css.replace('#', '')
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
}
