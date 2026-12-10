// Reading with a pen and a pencil: selecting text, highlights, typed notes on
// paper slips, ink written anywhere on the page, footnotes, dictionary.
//
// Marks are drawn into the page images by the typesetter (so they curl with
// the page); this module handles the input, the menus and cards, and an
// overlay canvas for what isn't in a page image yet: the selection, the
// stroke being written, and a finished stroke until its page is redrawn.
import { Annotations } from './book/annotations'
import { INK, strokePath } from './book/inkpath'
import { text, type PageRect, type Span } from './book/text'
import { closeAll, contains, fillDefinition, hideCard, hideMenu, isOpen, showCard, showMenu, type MenuItem } from './ui/cards'
import type { Rect, Vec } from './turn/curl'

export type NotesHost = {
  /** the visible page under a screen point, and the point in page coordinates */
  pageAt(p: Vec): { index: number; x: number; y: number } | null
  /** screen rect of a visible page */
  rectOf(index: number): Rect | null
  visible(): number[]
  annotations(): Annotations | null
  /** the page is drawn for the current annotations */
  fresh(index: number): boolean
  /** go to a location (section + fraction) */
  jumpTo(loc: number): void
  pageW(): number
}

const COLORS = ['yellow', 'green', 'pink', 'blue']
const PALM_MS = 700 // touches this soon after the pen was near are the hand resting on the page
const SLIP = { inside: 30, outside: 22, width: 15 }

type Selection = { section: number; anchor: [number, number]; start: number; end: number; text: string; rects: { index: number; rects: PageRect[] }[] }
type Stroke = { index: number; mode: 'ink' | 'erase' | 'select'; pts: number[]; t0: number; armed?: boolean }

export class Notes {
  private overlay = document.getElementById('overlay') as HTMLCanvasElement
  private ctx = this.overlay.getContext('2d')!
  private sel: Selection | null = null
  private extending: Vec | null = null // the latest point to extend the selection to
  private busy = false
  private stroke: Stroke | null = null
  private pending: Stroke[] = [] // finished strokes shown until their page is redrawn
  private penSeen = -1e9
  private moving = false
  slips: { id: string; index: number; y: number }[] = []

  constructor(private host: NotesHost) {
    new ResizeObserver(() => this.draw()).observe(this.overlay)
    document.addEventListener('pointerdown', (e) => {
      if (isOpen() && !contains(e.target as Node) && e.target !== this.overlay && (e.target as Element).id !== 'book') closeAll()
    })
  }

  // ---------------------------------------------------------------- the hand and the pen

  /** Palm rejection: a touch while the pen is on or near the screen is the hand. */
  rejectsTouch(e: PointerEvent) {
    if (e.pointerType !== 'touch') return false
    const why = this.stroke ? 'writing' : performance.now() - this.penSeen < PALM_MS ? 'pen near' : ''
    // (not by contact size: the X380's screen reports every finger as 50x50)
    return !!why
  }
  penNearby(e: PointerEvent) {
    if (e.pointerType === 'pen') this.penSeen = performance.now()
  }

  /** A pen touches the page: ink, or with the eraser end / the barrel button
   *  held, erase or select. Returns false if it isn't on a page. */
  penDown(e: PointerEvent): boolean {
    this.penSeen = performance.now()
    const p = this.host.pageAt({ x: e.clientX, y: e.clientY })
    if (!p || !this.host.annotations()) return false
    closeAll()
    const mode = e.button === 5 || e.buttons & 32 ? 'erase' : e.buttons & 2 ? 'select' : 'ink'
    this.stroke = { index: p.index, mode, pts: [p.x, p.y, e.pressure || 0.5], t0: e.timeStamp }
    if (mode === 'select') void this.startSelection({ x: e.clientX, y: e.clientY })
    this.draw()
    return true
  }

  penMove(e: PointerEvent) {
    this.penSeen = performance.now()
    const s = this.stroke
    if (!s) return
    const r = this.host.rectOf(s.index)
    if (!r) return
    const k = this.host.pageW() / r.w
    const all = e.getCoalescedEvents?.() ?? []
    for (const c of all.length ? all : [e]) s.pts.push((c.clientX - r.x) * k, (c.clientY - r.y) * k, c.pressure || 0.5)
    if (s.mode === 'select') this.extendSelection({ x: e.clientX, y: e.clientY })
    this.draw()
  }

  /** Returns true for a tap of the pen (no stroke), which the caller treats as a tap. */
  async penUp(e: PointerEvent): Promise<boolean> {
    this.penSeen = performance.now()
    const s = this.stroke
    this.stroke = null
    if (!s) return false
    const xs = s.pts.filter((_, i) => i % 3 === 0)
    const ys = s.pts.filter((_, i) => i % 3 === 1)
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
    if (s.mode === 'select') {
      this.endSelection()
      return false
    }
    if (e.timeStamp - s.t0 < 300 && x1 - x0 < 5 && y1 - y0 < 5) {
      this.draw()
      return true
    }
    const notes = this.host.annotations()!
    if (s.mode === 'erase') {
      this.draw()
      const path = s.pts.filter((_, i) => i % 3 !== 2)
      notes.remove(await text.erase(s.index, path))
      return false
    }
    this.pending.push(s)
    this.draw()
    // a short flat line under some words is an underline: it becomes a highlight
    if (y1 - y0 < 9 && x1 - x0 > 22 && x1 - x0 > 5 * (y1 - y0)) {
      const u = await text.underline(s.index, x0, x1, (y0 + y1) / 2)
      if (u) {
        this.pending = this.pending.filter((x) => x !== s)
        notes.add(Annotations.make({ kind: 'highlight', ...u, color: 'yellow' }))
        this.draw()
        return false
      }
    }
    const a = await text.anchorInk(s.index, s.pts)
    if (!a) {
      this.pending = this.pending.filter((x) => x !== s)
      this.draw()
      return false
    }
    notes.add(Annotations.make({ kind: 'ink', ...a, color: 'ink' }))
    return false
  }

  /** The typesetter has the new annotations and their pages are being redrawn. */
  redrawing() {
    for (const s of this.pending) s.armed = true
  }

  // ---------------------------------------------------------------- selection

  /** Could a long press at p select text? (on a page of a typeset book) */
  canSelectAt(p: Vec) {
    return !!this.host.annotations() && !!this.host.pageAt(p)
  }

  get selecting() {
    return !!this.sel
  }

  async startSelection(p: Vec) {
    const at = this.host.pageAt(p)
    if (!at || !this.host.annotations()) return false
    closeAll()
    const w = await text.word(at.index, at.x, at.y)
    if (!w) return false
    this.sel = { section: w.section, anchor: [w.start, w.end], start: w.start, end: w.end, text: w.text, rects: [] }
    await this.updateRects()
    return true
  }

  extendSelection(p: Vec) {
    this.extending = p
    if (!this.busy) void this.pumpExtend()
  }

  private async pumpExtend() {
    this.busy = true
    while (this.extending && this.sel) {
      const p = this.extending
      this.extending = null
      const at = this.host.pageAt(p)
      if (!at) continue
      const w = (await text.word(at.index, at.x, at.y)) ?? (await text.hit(at.index, at.x, at.y).then((h) => h && { section: h.section, start: h.offset, end: h.offset + 1 }))
      const sel = this.sel
      if (!w || !sel || w.section !== sel.section) continue
      sel.start = Math.min(sel.anchor[0], w.start)
      sel.end = Math.max(sel.anchor[1], w.end)
      await this.updateRects()
    }
    this.busy = false
  }

  private async updateRects() {
    const sel = this.sel
    if (!sel) return
    sel.rects = await text.rects(sel.section, sel.start, sel.end, this.host.visible())
    this.draw()
  }

  /** The finger (or pen) lets go of a selection: offer what to do with it. */
  async endSelection() {
    while (this.busy) await new Promise((r) => setTimeout(r, 10))
    const sel = this.sel
    if (!sel) return
    sel.text = await text.text(sel.section, sel.start, sel.end)
    this.menuFor({ kind: 'new', span: { section: sel.section, start: sel.start, end: sel.end, text: sel.text } })
  }

  /** Mouse double-click: select the word and offer the menu. */
  async selectWord(p: Vec) {
    if (await this.startSelection(p)) await this.endSelection()
  }

  clearSelection() {
    this.sel = null
    this.extending = null
    this.draw()
  }

  private screenBox(rects: { index: number; rects: PageRect[] }[]) {
    let x0 = Infinity
    let y0 = Infinity
    let x1 = -Infinity
    let y1 = -Infinity
    for (const { index, rects: rs } of rects) {
      const pr = this.host.rectOf(index)
      if (!pr) continue
      const k = pr.w / this.host.pageW()
      for (const r of rs) {
        x0 = Math.min(x0, pr.x + r.x * k)
        y0 = Math.min(y0, pr.y + r.y * k)
        x1 = Math.max(x1, pr.x + (r.x + r.w) * k)
        y1 = Math.max(y1, pr.y + (r.y + r.h) * k)
      }
    }
    return x0 < x1 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: innerWidth / 2, y: innerHeight / 2, w: 0, h: 0 }
  }

  private async menuFor(what: { kind: 'new'; span: Span } | { kind: 'highlight'; id: string }) {
    const notes = this.host.annotations()
    if (!notes) return
    const existing = what.kind === 'highlight' ? notes.get(what.id) : null
    const span: Span = existing ? { section: existing.section, start: existing.start, end: existing.end, text: existing.text } : (what as { span: Span }).span
    const box = existing ? this.screenBox(await text.rects(span.section, span.start, span.end, this.host.visible())) : this.screenBox(this.sel?.rects ?? [])
    const highlight = (color: string) => {
      if (existing) notes.update({ ...existing, color })
      else notes.add(Annotations.make({ kind: 'highlight', ...span, color }))
      this.clearSelection()
      hideMenu()
    }
    const items: MenuItem[] = [
      ...COLORS.map((c) => ({ color: c, on: existing?.color === c, title: `Highlight ${c}`, act: () => highlight(c) })),
      'sep',
      {
        label: existing?.note ? 'Edit note' : 'Note',
        act: () => {
          let a = existing
          if (!a) {
            a = Annotations.make({ kind: 'highlight', ...span, color: 'yellow' })
            notes.add(a)
          }
          this.clearSelection()
          hideMenu()
          this.editNote(a.id, { x: box.x + box.w / 2, y: box.y + box.h + 12 })
        },
      },
      { label: 'Define', act: () => void this.define(span.text, { x: box.x + box.w / 2, y: box.y + box.h + 12 }) },
      {
        label: 'Copy',
        act: () => {
          void navigator.clipboard.writeText(span.text)
          this.clearSelection()
          hideMenu()
        },
      },
    ]
    if (existing)
      items.push({
        label: 'Remove',
        act: () => {
          notes.remove([existing.id])
          hideMenu()
        },
      })
    showMenu(box, items)
  }

  private async define(selected: string, at: Vec) {
    hideMenu()
    this.clearSelection()
    const word = selected.split(/\s+/).find((w) => /\p{L}/u.test(w))?.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '') ?? selected
    const d = await window.quire.define(word)
    showCard(at, (el) => fillDefinition(el, word, d))
  }

  /** The paper slip of a highlight's note: write on it; it is saved when it closes. */
  editNote(id: string, at: Vec) {
    const notes = this.host.annotations()
    const a = notes?.get(id)
    if (!notes || !a) return
    let area: HTMLTextAreaElement
    let removed = false
    showCard(
      at,
      (el) => {
        el.innerHTML = '<div class="label">Note</div><textarea placeholder="Write a note…"></textarea><div class="actions"><button class="del">Remove note</button><button class="done">Done</button></div>'
        area = el.querySelector('textarea')!
        area.value = a.note
        el.querySelector<HTMLButtonElement>('.done')!.onclick = () => hideCard()
        el.querySelector<HTMLButtonElement>('.del')!.onclick = () => {
          removed = true
          hideCard()
        }
        setTimeout(() => area.focus(), 30)
      },
      () => {
        const now = notes.get(id)
        if (!now) return
        const note = removed ? '' : area.value.trim()
        if (note !== now.note) notes.update({ ...now, note })
      },
    )
  }

  // ---------------------------------------------------------------- taps

  /** A tap on the book: a slip, a link or footnote, a highlight. Returns false
   *  if it was none of these (the caller may turn the page). */
  async tap(p: Vec): Promise<boolean> {
    if (isOpen()) {
      closeAll()
      this.clearSelection()
      return true
    }
    const slip = this.slipAt(p)
    if (slip) {
      this.editNote(slip.id, { x: p.x, y: p.y + 14 })
      return true
    }
    const at = this.host.pageAt(p)
    const notes = this.host.annotations()
    if (!at || !notes) return false
    const h = await text.hit(at.index, at.x, at.y)
    if (!h) return false
    if (h.link) {
      const f = await text.follow(h.section, h.link)
      if (f?.kind === 'note') {
        showCard({ x: p.x, y: p.y + 18 }, (el) => {
          el.innerHTML = `<div class="label">${f.label ? `Note ${f.label.replace(/[[\]()]/g, '')}` : 'Note'}</div>${f.html}`
        })
        return true
      }
      if (f?.kind === 'jump') {
        this.host.jumpTo(f.loc)
        return true
      }
      if (f?.kind === 'external') {
        showCard({ x: p.x, y: p.y + 18 }, (el) => {
          el.innerHTML = '<div class="label">Link to the web</div><p></p>'
          el.querySelector('p')!.textContent = f.href
        })
        return true
      }
    }
    if (h.onText) {
      const hl = notes.highlightsAt(h.section, h.offset)[0]
      if (hl) {
        void this.menuFor({ kind: 'highlight', id: hl.id })
        return true
      }
    }
    return false
  }

  // ---------------------------------------------------------------- note slips

  async refreshSlips(onScreen: number[]) {
    this.slips = this.host.annotations() ? await text.slips(onScreen) : []
  }

  /** The slips as strips for the renderer: from under the page out past its outer edge. */
  slipStrips() {
    const out: { a: Vec; b: Vec; width: number }[] = []
    for (const s of this.slips) {
      const r = this.host.rectOf(s.index)
      if (!r) continue
      const right = this.isRight(s.index)
      const edge = right ? r.x + r.w : r.x
      const dir = right ? 1 : -1
      const y = r.y + s.y * (r.w / this.host.pageW())
      out.push({ a: { x: edge - dir * SLIP.inside, y }, b: { x: edge + dir * SLIP.outside, y }, width: SLIP.width })
    }
    return out
  }

  private isRight(index: number) {
    const v = this.host.visible()
    return v.length === 1 || index === Math.max(...v)
  }

  private slipAt(p: Vec) {
    return this.slips.find((s) => {
      const r = this.host.rectOf(s.index)
      if (!r) return false
      const right = this.isRight(s.index)
      const edge = right ? r.x + r.w : r.x
      const out = right ? p.x - edge : edge - p.x
      const y = r.y + s.y * (r.w / this.host.pageW())
      return out > -6 && out < SLIP.outside + 10 && Math.abs(p.y - y) < SLIP.width / 2 + 6
    })
  }

  // ---------------------------------------------------------------- overlay

  /** While a page moves the overlay is hidden (it shows flat pages only). */
  setMoving(moving: boolean) {
    if (moving === this.moving) return
    this.moving = moving
    this.draw()
  }

  /** Called every frame: drops finished strokes whose page has been redrawn. */
  frame() {
    const before = this.pending.length
    this.pending = this.pending.filter((s) => !(s.armed && this.host.fresh(s.index)))
    if (this.pending.length !== before) this.draw()
    return this.pending.length > 0
  }

  draw() {
    const c = this.overlay
    const dpr = devicePixelRatio
    const w = Math.round(c.clientWidth * dpr)
    const h = Math.round(c.clientHeight * dpr)
    if (c.width !== w || c.height !== h) {
      c.width = w
      c.height = h
    }
    const g = this.ctx
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.clearRect(0, 0, w, h)
    if (this.moving) return
    g.scale(dpr, dpr)
    if (this.sel) {
      g.fillStyle = 'rgb(60 120 220 / 0.26)'
      for (const { index, rects } of this.sel.rects) {
        const pr = this.host.rectOf(index)
        if (!pr) continue
        const k = pr.w / this.host.pageW()
        for (const r of rects) g.fillRect(pr.x + r.x * k, pr.y + r.y * k, r.w * k, r.h * k)
      }
    }
    for (const s of [...this.pending, ...(this.stroke ? [this.stroke] : [])]) {
      const pr = this.host.rectOf(s.index)
      if (!pr || s.mode === 'select') continue
      const k = pr.w / this.host.pageW()
      g.save()
      g.translate(pr.x, pr.y)
      g.scale(k, k)
      if (s.mode === 'erase') {
        g.strokeStyle = 'rgb(200 80 60 / 0.35)'
        g.lineWidth = 16
        g.lineCap = g.lineJoin = 'round'
        g.beginPath()
        for (let i = 0; i < s.pts.length; i += 3) g.lineTo(s.pts[i], s.pts[i + 1])
        g.stroke()
      } else {
        g.fillStyle = INK
        g.globalAlpha = 0.93
        g.fill(new Path2D(strokePath(s.pts)))
      }
      g.restore()
    }
  }

  // ---------------------------------------------------------------- export

  /** All highlights and notes of the book as Markdown, by chapter. */
  async markdown() {
    const notes = this.host.annotations()
    if (!notes) return null
    const { book, chapters } = await text.titles()
    const lines = [`# ${book}`, '', `*Highlights and notes from Quire, ${new Date().toLocaleDateString()}*`, '']
    const sections = [...new Set(notes.list.map((a) => a.section))].sort((a, b) => a - b)
    let lastTitle = ''
    for (const s of sections) {
      const here = notes.list.filter((a) => a.section === s).sort((a, b) => a.start - b.start)
      const title = chapters[s] || `Section ${s + 1}`
      if (title !== lastTitle) lines.push(`## ${title}`, '')
      lastTitle = title
      for (const a of here.filter((x) => x.kind === 'highlight')) {
        lines.push(`> ${a.text.replace(/\n/g, ' ')}`, '')
        if (a.note) lines.push(a.note, '')
      }
      const ink = here.filter((x) => x.kind === 'ink').length
      if (ink) lines.push(`*${ink} handwritten mark${ink > 1 ? 's' : ''} in the book.*`, '')
    }
    return { name: `${book} — notes.md`, text: lines.join('\n') }
  }
}
