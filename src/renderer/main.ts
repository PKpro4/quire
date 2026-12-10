import type { QuireApi, Typography } from '../preload/index'
import { PageStore, PdfSource, ReflowSource, type Source } from './book/pages'
import { Annotations } from './book/annotations'
import { Marks } from './book/state'
import { Notes } from './notes'
import { closeAll, isOpen } from './ui/cards'
import { FpsMeter } from './fps'
import { AMBIENTS, DEFAULT_LAMP, lightFor } from './render/light'
import { PAPERS } from './render/papers'
import { Renderer, type Leaf, type Scene } from './render/renderer'
import type { Rect, Vec } from './turn/curl'
import { Ribbon } from './turn/ribbon'
import { Turn } from './turn/turn'
import { Shelf } from './shelf/shelf'
import { DEFAULT_SOUND, Sound } from './sound/sound'
import { Tilt } from './tilt'
import { initLamp } from './ui/lamp'
import { Preview } from './ui/preview'
import { initSettings } from './ui/settings'
import { DEFAULT_TYPE, initTypography } from './ui/typography'

declare global {
  interface Window {
    quire: QuireApi
  }
}

type Mode = 'spread' | 'single'
type Geo = { mode: Mode; pageW: number; pageH: number; x0: number; y0: number; dpr: number }
type Book = { path: string; source: Source; count: number; starts: number[]; loc: number; run: number; complete: boolean; marks: Marks; notes: Annotations | null }

const canvas = document.getElementById('book') as HTMLCanvasElement
const message = document.getElementById('message') as HTMLDivElement
const renderer = new Renderer(canvas)
const fps = new FpsMeter(renderer.gpu)
const store = new PageStore(renderer, () => requestDraw())
const preview = new Preview()
const ribbon = new Ribbon()
const tilt = new Tilt()
const sound = new Sound()
/** The reading room (app-wide): where the lamp knob is, and the ambient mode. */
let lampAt: [number, number] = DEFAULT_LAMP
let ambient = 'lamp'
/** Typography (app-wide). */
let typography: Typography = { ...DEFAULT_TYPE }
let laidOut = '' // what the current layout was made for
let anchor: { loc: number; cur: number } | null = null // the reading place a layout was made for, and where it put it

let book: Book | null = null
let geo: Geo | null = null
let viewport = { cssW: 1, cssH: 1, dpr: 1 }
let forcedMode: Mode | null = null
/** Spread mode: index of the right-hand page (even; the cover sits alone on the
 *  right). Single mode: the page shown. */
let cur = 0
let active: { turn: Turn; dir: 1 | -1; map: (dx: number, dy: number) => Vec; pages: number[] } | null = null
/** Leaves flipping by on their own while riffling. */
let flutters: { turn: Turn; dir: 1 | -1 }[] = []

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const valid = (i: number) => !!book && i >= 0 && i < book.count

function showMessage(text: string | null) {
  message.textContent = text ?? ''
  message.hidden = !text
}

// ---------------------------------------------------------------- layout

function computeGeo(source: Source): Geo {
  const { cssW, cssH, dpr } = viewport
  const mode: Mode = forcedMode ?? (cssW / cssH > 1.15 ? 'spread' : 'single')
  const n = mode === 'spread' ? 2 : 1
  const margin = Math.max(24, Math.min(cssW, cssH) * 0.04)
  const pageH = Math.min(cssH - 2 * margin, (cssW - 2 * margin) / n / source.aspect)
  // Snap to whole device pixels so flat pages map 1:1 onto the screen.
  const devW = Math.floor(pageH * source.aspect * dpr)
  const devH = Math.floor(pageH * dpr)
  return {
    mode,
    pageW: devW / dpr,
    pageH: devH / dpr,
    x0: Math.round((cssW * dpr - devW * n) / 2) / dpr,
    y0: Math.round((cssH * dpr - devH) / 2) / dpr,
    dpr,
  }
}

const spineX = () => (geo!.mode === 'spread' ? geo!.x0 + geo!.pageW : geo!.x0)
/** Spread: 0 = left page, 1 = right page. Single: 0 = the page. */
const pageRect = (k: 0 | 1): Rect => ({ x: geo!.x0 + k * geo!.pageW, y: geo!.y0, w: geo!.pageW, h: geo!.pageH })

const firstVisible = () => (geo?.mode === 'spread' && valid(cur - 1) ? cur - 1 : cur)
const fromPage = (p: number) => (geo!.mode === 'spread' && p % 2 === 1 ? p + 1 : p)

// A location is section index + fraction through it, so it survives re-layout.
function pageToLoc(p: number) {
  const { starts, count } = book!
  let s = starts.length - 1
  while (s > 0 && starts[s] > p) s--
  const len = (starts[s + 1] ?? count) - starts[s]
  return s + (p - starts[s]) / len
}
function locToPage(loc: number) {
  const { starts, count } = book!
  const s = clamp(Math.floor(loc), 0, starts.length - 1)
  const len = (starts[s + 1] ?? count) - starts[s]
  return clamp(starts[s] + Math.round((loc - s) * len), 0, count - 1)
}

/** Locations spanned by page p: [start, start of the next page). */
const locRange = (p: number): [number, number] => [pageToLoc(p), pageToLoc(p + 1)]
const marked = (p: number) => valid(p) && book!.marks.marked(...locRange(p))
/** The other side of page p's sheet (spread mode; single pages have blank backs). */
const mate = (p: number) => (geo!.mode === 'spread' ? (p % 2 === 0 ? p + 1 : p - 1) : -1)
/** How page p looks: wear, and whether its sheet's corner is folded (cut) and
 *  the flap lies on this side. */
function look(p: number) {
  if (!valid(p)) return { grime: 0, cut: false, flap: false }
  const flap = marked(p)
  return { grime: book!.marks.pageWear(...locRange(p)).grime, cut: flap || marked(mate(p)), flap }
}
const foldSize = () => geo!.pageW * 0.085

let layoutSeq = 0
let relayoutTimer = 0
function scheduleRelayout() {
  clearTimeout(relayoutTimer)
  relayoutTimer = window.setTimeout(relayout, book?.source instanceof ReflowSource ? 200 : 0)
}

async function relayout() {
  if (!book) return
  const b = book
  const g = computeGeo(b.source)
  const old = geo
  const loc = old ? pageToLoc(firstVisible()) : b.loc
  active = null
  const reflow = b.source instanceof ReflowSource
  const key = JSON.stringify([g.pageW, g.pageH, g.dpr, reflow && g.mode, reflow && typography])
  if (!old || key !== laidOut) {
    const seq = ++layoutSeq
    // a typography change keeps the old pages up until the new ones arrive
    const sameSize = !!old && old.pageW === g.pageW && old.pageH === g.pageH && old.dpr === g.dpr
    if (reflow && !sameSize) showMessage('Typesetting…')
    laidOut = key
    // Only the sections up to the reading position (+1 for the facing page)
    // are needed now; the rest arrives through onLayoutProgress.
    let lay
    try {
      lay = await b.source.layout(g.pageW, g.pageH, g.dpr, g.mode === 'spread', typography, Math.floor(loc) + 1)
    } catch (err) {
      if (seq !== layoutSeq) return // cancelled by a newer layout
      throw err
    }
    if (seq !== layoutSeq || book !== b) return
    b.count = lay.pageCount
    b.starts = lay.sectionStarts
    b.run = lay.run
    b.complete = lay.complete
    store.reset(b.source, sameSize)
  }
  geo = g
  cur = fromPage(locToPage(loc))
  anchor = { loc, cur }
  showMessage(null)
  flutters = []
  resetRibbon()
  pagesChanged()
}

let saveTimer = 0
function pagesChanged() {
  if (!book || !geo) return
  const order =
    geo.mode === 'spread'
      ? [cur, cur - 1, cur + 1, cur + 2, cur - 2, cur - 3, cur + 3, cur + 4, cur - 4, cur - 5, cur + 5, cur + 6, cur + 7, cur + 8, cur + 9, cur + 10]
      : [cur, cur + 1, cur - 1, cur + 2, cur - 2, cur + 3, cur + 4, cur + 5]
  store.want(order.filter(valid))
  book.loc = pageToLoc(firstVisible())
  clearTimeout(saveTimer)
  const { path, loc } = book
  // how far through, for the shelf: only known once every section is measured
  const done = book.complete ? { progress: Math.min(1, (cur + 1) / book.count), pages: book.count } : {}
  saveTimer = window.setTimeout(() => window.quire.saveBook(path, { loc, ...done }), 500)
  scheduleSlips()
  ribbon.anchor(ribbonPath().A)
  requestDraw()
}

// ---------------------------------------------------------------- turning

function canTurn(dir: 1 | -1) {
  return dir > 0 ? valid(cur + 1) : geo!.mode === 'spread' ? valid(cur - 1) : cur > 0
}

/** Begin a turn. 'grab' is where the page was touched; null means the outer edge. */
function startTurn(dir: 1 | -1, grab: Vec | null): boolean {
  if (!geo || !book || !canTurn(dir)) return false
  const { turn, map } = makeTurn(dir, grab)
  const spread = geo.mode === 'spread'
  const pages = spread ? (dir > 0 ? [cur, cur + 1] : [cur - 1, cur - 2]) : [dir > 0 ? cur : cur - 1]
  active = { turn, dir, map, pages: pages.filter(valid) }
  sound.lift()
  return true
}

function makeTurn(dir: 1 | -1, grab: Vec | null) {
  const g = geo!
  const spread = g.mode === 'spread'
  const spine = spineX()
  const leaf = spread && dir > 0 ? pageRect(1) : pageRect(0)
  const startsTurned = !spread && dir < 0 // previous page comes back from the left
  const side = leaf.x + leaf.w / 2 > spine ? 1 : -1
  const y = grab ? clamp(grab.y, leaf.y + 2, leaf.y + leaf.h - 2) : leaf.y + leaf.h * 0.85
  // The grabbed point stays under the finger. Grabs right next to the spine are
  // moved outward, or the whole turn would happen within a few pixels.
  const x = grab && !startsTurned ? spine + side * clamp(Math.abs(grab.x - spine), 0.35 * leaf.w, leaf.w) : spine + side * leaf.w
  const turn = new Turn({ leaf, spineX: spine, P0: { x, y }, startsTurned })
  const { P0 } = turn.setup
  const Pm = turn.Pm
  // A page coming back from the left is pulled by its fold, which tracks the finger.
  const map = startsTurned
    ? (dx: number, dy: number) => ({ x: Pm.x + 2 * dx, y: Pm.y + dy })
    : (dx: number, dy: number) => ({ x: P0.x + dx, y: P0.y + dy })
  return { turn, map }
}

/** The page came to rest: advance the reading position if it was turned. */
function settle() {
  const { turn, dir, pages } = active!
  sound.land(peakSpeed.get(turn) ?? 0)
  const before = cur
  if (turn.target === 'turned' && !turn.setup.startsTurned) cur += geo!.mode === 'spread' ? 2 * dir : 1
  if (turn.target === 'flat' && turn.setup.startsTurned) cur -= 1
  active = null
  if (cur !== before) {
    for (const p of pages) book!.marks.addTurn(pageToLoc(p))
    ribbon.kick(-dir * 260, -60)
  }
  pagesChanged()
}

/** Jump an animating turn to its end (a new gesture interrupts it). */
function finishActive() {
  if (active && !active.turn.dragging) settle()
}

function animatedTurn(dir: 1 | -1) {
  if (active?.turn.dragging) return
  finishActive()
  if (!startTurn(dir, null)) return
  const t = active!.turn
  const ex = Math.sign(t.Pm.x - t.setup.P0.x)
  // A little upward velocity makes the corner travel in an arc, like a hand.
  if (t.setup.startsTurned) t.launch('flat', { x: -ex * 1400, y: -700 })
  else t.launch('turned', { x: ex * 1400, y: -700 })
  requestDraw()
}

// ---------------------------------------------------------------- scene + frame loop

function buildScene(): Scene & { shown: number[] } {
  const g = geo!
  const spread = g.mode === 'spread'
  const pages: Scene['pages'] = []
  const shown: number[] = []
  // While riffling, the book shows the spread being riffled to; pages that
  // aren't loaded yet show grey lines until the finger lets go.
  const base = riffle ? fromPage(riffle.target) : cur
  const add = (i: number, rect: Rect) =>
    valid(i) && shown.push(i) && pages.push({ rect, tex: store.get(i) ?? (riffle ? renderer.greeked : null), ...look(i) })
  const tex = (i: number) => (valid(i) ? (shown.push(i), store.get(i)) : null)
  const leafOf = (rect: Rect, f: number, b: number | null, curl: Leaf['curl']): Leaf => {
    const lf = look(f)
    const lb = b === null ? null : look(b)
    return { rect, front: tex(f), back: b === null ? null : tex(b), backBlank: b === null, curl, grime: [lf.grime, lb?.grime ?? 0], ear: [lf.cut, lf.flap, !!lb?.flap] }
  }
  const leaves: Leaf[] = []
  if (!active) {
    if (spread) {
      add(base - 1, pageRect(0))
      add(base, pageRect(1))
    } else add(base, pageRect(0))
  } else {
    const { turn, dir } = active
    const curl = turn.curl(g.pageW * 0.16)
    if (spread && dir > 0) {
      add(cur - 1, pageRect(0))
      add(cur + 2, pageRect(1))
      leaves.push(leafOf(pageRect(1), cur, cur + 1, curl))
    } else if (spread) {
      add(cur - 3, pageRect(0))
      add(cur, pageRect(1))
      leaves.push(leafOf(pageRect(0), cur - 1, cur - 2, curl))
    } else {
      add(dir > 0 ? cur + 1 : cur, pageRect(0))
      leaves.push(leafOf(pageRect(0), dir > 0 ? cur : cur - 1, null, curl))
    }
  }
  for (const f of flutters) {
    const t = f.turn
    leaves.push({
      rect: t.setup.leaf, front: renderer.greeked, back: renderer.greeked, backBlank: !spread,
      curl: t.curl(g.pageW * 0.16), grime: [0, 0], ear: [false, false, false],
    })
  }
  const st = stacks(base)
  const [tl, tr] = [st.list[0].depth, st.list[1].depth]
  const rects = pages.map((p) => p.rect)
  if (leaves[0]) rects.push(leaves[0].rect)
  const x = Math.min(...rects.map((r) => r.x)) - 0.55 * tl
  const right = Math.max(...rects.map((r) => r.x + r.w)) + 0.55 * tr
  updatePageInfo()
  const first = spread && valid(base - 1) ? base - 1 : base
  const crease = book!.marks.pageWear(pageToLoc(first), pageToLoc(base + 1)).crease
  const rb = ribbonPath(base)
  return {
    spineX: spineX(),
    book: { x, y: g.y0, w: right - x, h: g.pageH + 0.8 * Math.max(tl, tr) },
    pages,
    leaves,
    stacks: st.list,
    sheetPx: st.sheetPx,
    count: book!.count,
    fold: foldSize(),
    crease,
    ribbon: { pts: rb.top ? [rb.top, ...ribbon.pts] : ribbon.pts, width: g.pageW * 0.024 },
    // note slips lie between the pages of the open spread: hidden while pages move
    slips: active || riffle || flutters.length ? [] : notes.slipStrips(),
    light: lightFor(lampAt, AMBIENTS[ambient], { w: viewport.cssW, h: viewport.cssH }, { x: spread ? spineX() : g.x0 + g.pageW / 2, y: g.y0 + g.pageH / 2 }, g.pageH, performance.now() / 1000),
    tilt: tilt.value,
    shown,
  }
}

// ---------------------------------------------------------------- page stacks

/** The sheets lying under the open pages on each side ([left, right]). */
function stacks(cur_ = cur) {
  const cur = cur_
  const g = geo!
  const spread = g.mode === 'spread'
  const count = book!.count
  const sheets = spread ? Math.ceil((count + 1) / 2) : count
  const sheetPx = Math.min(36, Math.max(10, sheets * 0.16)) / Math.max(sheets, 1)
  const below = spread ? [Math.max(0, cur / 2 - 1), Math.max(0, Math.ceil((count - cur) / 2) - 1)] : [cur, Math.max(0, count - 1 - cur)]
  const rect = (k: 0 | 1) => (spread ? pageRect(k) : pageRect(0))
  const list = [
    { rect: rect(0), depth: below[0] * sheetPx, first: spread ? cur - 3 : cur - 1, step: spread ? -2 : -1, sheets: below[0] },
    { rect: rect(1), depth: below[1] * sheetPx, first: spread ? cur + 2 : cur + 1, step: spread ? 2 : 1, sheets: below[1] },
  ]
  return { list, sheetPx }
}

/** Per-page grime and dog-ears for drawing the stack edges. */
let infoKey = ''
function updatePageInfo() {
  const b = book!
  const key = `${b.path}|${b.count}|${b.marks.version}|${b.marks.wearOn}|${geo!.mode}`
  if (key === infoKey) return
  infoKey = key
  const data = new Uint8Array(b.count * 4)
  for (let p = 0; p < b.count; p++) {
    const l = look(p)
    data[p * 4] = Math.round(l.grime * 255)
    data[p * 4 + 1] = l.cut ? 255 : 0
  }
  renderer.setPageInfo(data)
}

const STACK_DIR = [{ x: -0.55, y: 0.8 }, { x: 0.55, y: 0.8 }]
/** Which stack (0 left, 1 right) the point is over, with some slack around
 *  the thin edge; null if none, or if that side has no pages to riffle. */
function stackAt(p: Vec): 0 | 1 | null {
  const { list } = stacks()
  for (const k of [1, 0] as const) {
    const s = list[k]
    if (!s.sheets) continue
    const r = s.rect
    if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) continue // on the page itself
    const d = STACK_DIR[k]
    const t1x = (p.x - r.x) / d.x
    const t2x = (p.x - r.x - r.w) / d.x
    const t1y = (p.y - r.y) / d.y
    const t2y = (p.y - r.y - r.h) / d.y
    const lo = Math.max(Math.min(t1x, t2x), Math.min(t1y, t2y), 0)
    const hi = Math.min(Math.max(t1x, t2x), Math.max(t1y, t2y), s.depth + 18)
    if (lo <= hi) return k
  }
  return null
}

// ---------------------------------------------------------------- riffle

type Riffle = { side: 0 | 1; edge: 'outer' | 'bottom'; target: number; last: number; lastFlutter: number }
let riffle: Riffle | null = null

/** The page a riffle at point p lands on: how far along the stack's edge p is
 *  decides how deep into that stack. */
function riffleTarget(r: Riffle, p: Vec) {
  const g = geo!
  const rect = stacks().list[r.side].rect
  const sign = r.side ? 1 : -1
  let f: number
  if (r.edge === 'outer') f = (p.y - rect.y) / rect.h
  else if (g.mode === 'spread') f = (sign * (p.x - spineX())) / g.pageW
  else f = (sign * (p.x - (g.x0 + g.pageW / 2))) / (g.pageW / 2)
  f = clamp(f, 0, 1)
  const last = book!.count - 1
  return r.side ? Math.round(cur + f * (last - cur)) : Math.round(cur - f * cur)
}

function riffleMove(p: Vec, now: number) {
  const r = riffle!
  const g = geo!
  r.target = riffleTarget(r, p)
  const spread = fromPage(r.target)
  // a leaf flutters past for every few pages, as many as look right
  if (spread !== r.last && now - r.lastFlutter > 70 && flutters.length < 3) {
    const dir = spread > r.last ? 1 : -1
    const { turn } = makeTurn(dir, null)
    const ex = Math.sign(turn.Pm.x - turn.setup.P0.x)
    if (turn.setup.startsTurned) turn.launch('flat', { x: -ex * 2600, y: -900 })
    else turn.launch('turned', { x: ex * 2600, y: -900 })
    flutters.push({ turn, dir })
    sound.leaf()
    r.last = spread
    r.lastFlutter = now
    ribbon.kick(-dir * 120)
  }
  // the preview floats over the middle of the riffled side
  const w = g.pageW * 0.46
  const h = g.pageH * 0.46
  const rect = stacks().list[r.side].rect
  preview.show(book!.source, r.target, book!.count, rect.x + (rect.w - w) / 2, g.y0 + g.pageH * 0.22, w, h)
  requestDraw()
}

function riffleEnd() {
  const r = riffle!
  riffle = null
  preview.hide()
  const to = fromPage(r.target)
  if (to !== cur) {
    cur = to
    ribbon.kick(cur > r.last ? -200 : 200)
    pagesChanged()
  }
}

// ---------------------------------------------------------------- ribbon

/** Where the ribbon runs: along the spread from the head of the spine to the
 *  bottom edge if it marks the open pages, otherwise out from between the
 *  sheets of a stack. The loose tail hangs from A. */
function ribbonPath(cur_ = cur): { top: Vec | null; A: Vec } {
  const cur = cur_
  const g = geo!
  const W = g.pageW
  const spine = spineX()
  const bottom = g.y0 + g.pageH
  // an unplaced ribbon hangs from the back of the book
  const r = book!.marks.ribbon
  const at = r === null ? fromPage(book!.count - 1) : fromPage(locToPage(r))
  if (at === cur) return { top: { x: spine + 0.02 * W, y: g.y0 - 4 }, A: { x: spine + 0.075 * W, y: bottom } }
  const k = at > cur ? 1 : 0
  const s = stacks(cur)
  const st = s.list[k]
  const sheets = Math.abs(at - cur) / (g.mode === 'spread' ? 2 : 1)
  const t = Math.min(st.depth, Math.max(0, sheets - 1) * s.sheetPx)
  const d = STACK_DIR[k]
  return { top: null, A: { x: spine + (k ? 1 : -1) * 0.03 * W + d.x * t, y: bottom + d.y * t } }
}

function resetRibbon() {
  const g = geo!
  const room = viewport.cssH - (g.y0 + g.pageH) // desk below the book
  const n = 12
  ribbon.reset(ribbonPath().A, n, (room + 36) / n)
}

/** Long-press on the tail moves the ribbon here; pulling it jumps to its page. */
function placeRibbon() {
  book!.marks.setRibbon(pageToLoc(firstVisible()))
  ribbon.anchor(ribbonPath().A)
  ribbon.kick(0, -300)
  requestDraw()
}

function jumpToRibbon() {
  const r = book!.marks.ribbon
  if (r !== null) flipTo(fromPage(locToPage(r)))
}

/** Go to another spread with a flourish of flipping leaves. */
function flipTo(to: number) {
  if (to === cur) return
  const dir = to > cur ? 1 : -1
  const { turn } = makeTurn(dir, null)
  const ex = Math.sign(turn.Pm.x - turn.setup.P0.x)
  if (turn.setup.startsTurned) turn.launch('flat', { x: -ex * 2200, y: -800 })
  else turn.launch('turned', { x: ex * 2200, y: -800 })
  flutters.push({ turn, dir })
  sound.leaf()
  cur = to
  pagesChanged()
}

// ---------------------------------------------------------------- dog-ears

/** The visible page whose top outer corner is near p: [page, its rect]. */
function cornerAt(p: Vec, reach: number): [number, Rect] | null {
  const g = geo!
  const cands: [number, Rect][] = g.mode === 'spread' ? [[cur, pageRect(1)], [cur - 1, pageRect(0)]] : [[cur, pageRect(0)]]
  for (const [page, r] of cands) {
    if (!valid(page)) continue
    const outerRight = r.x + r.w / 2 > spineX()
    const a = outerRight ? r.x + r.w - p.x : p.x - r.x
    const b = p.y - r.y
    if (a >= -12 && b >= -12 && a <= reach && b <= reach) return [page, r]
  }
  return null
}

let raf = 0
let lastFrame = 0
function requestDraw() {
  if (!raf) raf = requestAnimationFrame(frame)
}

function frame(now: number) {
  raf = 0
  if (shelf.visible) return // the shelf covers the desk; draw again when it goes
  const dt = lastFrame ? (now - lastFrame) / 1000 : 1 / 60
  let moving = !!active?.turn.dragging
  if (active && !active.turn.dragging) {
    if (active.turn.step(dt)) settle()
    else moving = true
  }
  flutters = flutters.filter((f) => !f.turn.step(dt))
  if (riffle && geo && book) ribbon.anchor(ribbonPath(fromPage(riffle.target)).A)
  if (flutters.length || riffle) moving = true
  rustle(dt)
  const swaying = geo && book ? ribbon.step(dt) : false
  const tilting = tilt.step(dt)
  const uploaded = store.uploadOne()
  const inkPending = notes.frame()
  notes.setMoving(!!active || flutters.length > 0 || !!riffle)
  if (geo && book) {
    const scene = buildScene()
    renderer.draw(scene)
    // riffled-past pages are only glimpsed: don't typeset them
    store.setMotion(!!active || flutters.length > 0 || !!riffle, riffle ? [] : scene.shown)
  }
  fps.info = book ? `${geo?.mode} · page ${firstVisible() + 1}/${book.count} · ${store.size} textures` : ''
  fps.frame(now, moving)
  frameCount++
  // Keep drawing while something moves; idle frames cost nothing.
  clearTimeout(flickerTimer)
  if ((moving && !active?.turn.dragging) || swaying || tilting || uploaded || store.hasPending() || inkPending) requestDraw()
  else if (AMBIENTS[ambient].flicker) flickerTimer = window.setTimeout(requestDraw, 33) // a gentle flame needs no more than 30 fps
  lastFrame = moving || swaying || tilting ? now : 0
}
let flickerTimer = 0
let frameCount = 0

/** Paper sound follows the pages: how fast every moving page travels, in page widths per second. */
const lastP = new WeakMap<Turn, Vec>()
const peakSpeed = new WeakMap<Turn, number>()
function rustle(dt: number) {
  if (!geo) return
  let speed = 0
  for (const t of [...(active ? [active.turn] : []), ...flutters.map((f) => f.turn)]) {
    const prev = lastP.get(t)
    const v = prev && dt > 0 ? Math.hypot(t.P.x - prev.x, t.P.y - prev.y) / dt / geo.pageW : 0
    lastP.set(t, { ...t.P })
    peakSpeed.set(t, Math.max(peakSpeed.get(t) ?? 0, v))
    speed += v
  }
  sound.rustle(speed)
}

// ---------------------------------------------------------------- input

type Ptr = {
  id: number
  start: Vec
  t0: number
  state: 'pending' | 'turning' | 'ignored' | 'riffle' | 'ribbon' | 'select'
  stack: 0 | 1 | null // started on a page stack
  corner: [number, Rect] | null // started at a top outer corner (maybe a dog-ear)
  hold: number // long-press timer (ribbon)
  press: number // long-press timer (selecting text)
}
let ptr: Ptr | null = null
let lastInput = performance.now()

canvas.addEventListener('pointerdown', (e) => {
  lastInput = performance.now()
  notes.penNearby(e)
  if (pen !== null || !geo || !book) return
  // the pen writes (or erases, or selects with its button) wherever it touches a page
  if (e.pointerType === 'pen' && !ptr && !active && notes.penDown(e)) {
    pen = e.pointerId
    try {
      canvas.setPointerCapture(e.pointerId)
    } catch {
      // synthetic pointers (self-test) can't be captured
    }
    return
  }
  if (notes.rejectsTouch(e)) return // the hand resting on the page while writing
  if (ptr || (e.pointerType === 'mouse' && e.button !== 0)) return
  finishActive() // grabbing a falling page completes it first
  if (active) return
  const p = { x: e.clientX, y: e.clientY }
  ptr = { id: e.pointerId, start: p, t0: e.timeStamp, state: 'pending', stack: stackAt(p), corner: cornerAt(p, geo.pageW * 0.16), hold: 0, press: 0 }
  // hold still on the text to select it
  if (ptr.stack === null && notes.canSelectAt(p)) {
    const q = ptr
    q.press = window.setTimeout(() => {
      if (ptr !== q || q.state !== 'pending') return
      q.state = 'select'
      void notes.startSelection(q.start)
    }, 450)
  }
  // the tail is grabbed below the book only: on the stack edge, a touch riffles
  const st = stacks().list
  const below = p.y > geo.y0 + geo.pageH + 0.8 * Math.max(st[0].depth, st[1].depth) + 1
  if (below && ribbon.nearest(p).dist < 18) {
    // the ribbon's tail: hold to place it here, pull to go to its page
    const q = ptr
    q.state = 'ribbon'
    q.hold = window.setTimeout(() => {
      if (ptr === q && !ribbon.held) {
        placeRibbon()
        q.state = 'ignored'
      }
    }, 500)
  }
  try {
    canvas.setPointerCapture(e.pointerId)
  } catch {
    // synthetic pointers (self-test) can't be captured
  }
})

canvas.addEventListener('pointermove', (e) => {
  notes.penNearby(e)
  if (e.pointerId === pen) return notes.penMove(e)
  if (!ptr || e.pointerId !== ptr.id || !geo) return
  const dx = e.clientX - ptr.start.x
  const dy = e.clientY - ptr.start.y
  const p = { x: e.clientX, y: e.clientY }
  if (ptr.state === 'ribbon') {
    // fingers jitter while holding: only a clear move turns the hold into a drag
    if (!ribbon.held && Math.hypot(dx, dy) < 14) return
    clearTimeout(ptr.hold)
    ribbon.held = { index: ribbon.held?.index ?? ribbon.nearest(ptr.start).index, at: p }
    requestDraw()
    return
  }
  if (ptr.state === 'riffle') return riffleMove(p, e.timeStamp)
  if (ptr.state === 'select') return notes.extendSelection(p)
  if (ptr.state === 'pending') {
    if (Math.hypot(dx, dy) < 6) return
    clearTimeout(ptr.press)
    ptr.state = 'ignored'
    if (ptr.stack !== null) {
      const s = ptr.stack
      const r = stacks().list[s].rect
      const outer = s ? ptr.start.x > r.x + r.w : ptr.start.x < r.x
      riffle = { side: s, edge: outer && ptr.start.y < r.y + r.h ? 'outer' : 'bottom', target: cur, last: cur, lastFlutter: 0 }
      ptr.state = 'riffle'
      return riffleMove(p, e.timeStamp)
    }
    // pulling a top corner inward and down may become a dog-ear, so allow steep drags there
    const steepCorner = ptr.corner && dy > 0
    if (Math.abs(dx) < Math.abs(dy) * 0.5 && !steepCorner) return
    // Spread: the touched page is the one that turns. Single: the direction decides.
    const dir = geo.mode === 'spread' ? (ptr.start.x >= spineX() ? 1 : -1) : dx < 0 ? 1 : -1
    if (dir > 0 ? dx >= 0 : dx <= 0) return
    if (!startTurn(dir, ptr.start)) return
    ptr.state = 'turning'
  }
  if (ptr.state === 'turning' && active?.turn.dragging) {
    active.turn.drag(active.map(dx, dy), e.timeStamp)
    requestDraw()
  }
})

function pointerEnd(e: PointerEvent) {
  if (e.pointerId === pen) {
    pen = null
    const p = { x: e.clientX, y: e.clientY }
    void notes.penUp(e).then((tapped) => tapped && tap(p))
    return
  }
  if (!ptr || e.pointerId !== ptr.id) return
  clearTimeout(ptr.press)
  const d = { x: e.clientX - ptr.start.x, y: e.clientY - ptr.start.y }
  clearTimeout(ptr.hold)
  if (ptr.state === 'turning' && active?.turn.dragging) {
    if (ptr.corner && isDogEar(ptr.corner, d)) {
      // a short diagonal pull on the corner folds it instead of turning
      book!.marks.addBookmark(pageToLoc(ptr.corner[0]))
      sound.fold()
      active = null
      pagesChanged()
    } else active.turn.release(e.timeStamp)
    requestDraw()
  } else if (ptr.state === 'riffle') riffleEnd()
  else if (ptr.state === 'ribbon') {
    if (ribbon.held) {
      ribbon.held = null
      // laid onto the open pages: the ribbon goes here; pulled away: go to its page
      const g = geo!
      const onPages = e.clientY < g.y0 + g.pageH && e.clientX > g.x0 && e.clientX < g.x0 + (g.mode === 'spread' ? 2 : 1) * g.pageW
      if (onPages || book!.marks.ribbon === null) placeRibbon()
      else if (d.y > 30) jumpToRibbon()
      requestDraw()
    }
  } else if (ptr.state === 'select') void notes.endSelection()
  else if (ptr.state === 'pending' && e.type === 'pointerup' && e.timeStamp - ptr.t0 < 500) tap(ptr.start)
  ptr = null
}

function isDogEar([page, r]: [number, Rect], d: Vec) {
  if (marked(page)) return false
  const inward = r.x + r.w / 2 > spineX() ? -d.x : d.x
  const dist = Math.hypot(d.x, d.y)
  return inward > 0 && d.y > 0.3 * inward && dist >= 12 && dist <= 0.3 * geo!.pageW
}
canvas.addEventListener('pointerup', pointerEnd)
canvas.addEventListener('dblclick', (e) => void notes.selectWord({ x: e.clientX, y: e.clientY }))
canvas.addEventListener('pointercancel', pointerEnd)

/** A tap: a dog-ear unfolds; a note slip, link, footnote or highlight opens;
 *  near a page's outer edge, the page turns. */
function tap(p: Vec) {
  if (!geo) return
  // tapping a dog-ear unfolds it
  const c = cornerAt(p, foldSize() * 1.3)
  if (c && marked(c[0])) {
    book!.marks.removeBookmarks(...locRange(c[0]))
    sound.fold()
    requestDraw()
    return
  }
  // (links and highlights first: asking the typesetter takes a moment)
  taps++
  void notes
    .tap(p)
    .then((handled) => handled || edgeTap(p))
    .finally(() => taps--)
}
let taps = 0 // taps still being looked up

function edgeTap(p: Vec) {
  if (!geo) return
  const rel = (p.x - geo.x0) / geo.pageW // in pages from the book's left edge
  if (geo.mode === 'spread') {
    if (rel > 1.55) animatedTurn(1)
    else if (rel < 0.45) animatedTurn(-1)
  } else if (rel > 0.65) animatedTurn(1)
  else if (rel < 0.35) animatedTurn(-1)
}

// Touchpad: a horizontal two-finger swipe drags the page like a finger would.
let wheel: { acc: number; last: number; timer: number } | null = null
let lastVWheel = -1e9
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault()
    lastInput = performance.now()
    if (!geo || ptr) return
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? geo.pageW : 1
    const dx = e.deltaX * unit
    const dy = e.deltaY * unit
    if (wheel || Math.abs(dx) > Math.abs(dy)) {
      if (!wheel) {
        if (active?.turn.dragging) return
        finishActive()
        if (!startTurn(dx > 0 ? 1 : -1, null)) return
        wheel = { acc: 0, last: e.timeStamp, timer: 0 }
      }
      const w = wheel
      w.acc += dx
      w.last = e.timeStamp
      if (active?.turn.dragging) {
        active.turn.drag(active.map(-w.acc, 0), e.timeStamp)
        requestDraw()
      }
      clearTimeout(w.timer)
      w.timer = window.setTimeout(() => {
        if (active?.turn.dragging) {
          active.turn.release(w.last)
          requestDraw()
        }
        wheel = null
      }, 120)
    } else if (dy !== 0) {
      // Mouse wheel / vertical swipe: one turn per burst of events.
      if (e.timeStamp - lastVWheel > 300) animatedTurn(dy > 0 ? 1 : -1)
      lastVWheel = e.timeStamp
    }
  },
  { passive: false },
)

window.addEventListener('keydown', (e) => {
  lastInput = performance.now()
  if (shelf.visible && e.key !== 'F3' && !(e.ctrlKey && e.key.toLowerCase() === 'o')) {
    if (e.key === 'Escape') {
      if (shelf.selected) shelf.tap(-1, -1)
      else if (book) hideShelf()
    } else if (['ArrowRight', 'PageDown'].includes(e.key)) shelf.step(1)
    else if (['ArrowLeft', 'PageUp'].includes(e.key)) shelf.step(-1)
    else if (e.key === 'Enter') void shelf.openSelected()
    return
  }
  if (e.key === 'F3') {
    fps.toggle()
    e.preventDefault()
  } else if (e.ctrlKey && e.key.toLowerCase() === 'o') {
    e.preventDefault()
    void window.quire.chooseBook().then((p) => {
      if (p) void openBook(p)
    })
  } else if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(e.key)) {
    e.preventDefault()
    animatedTurn(1)
  } else if (e.ctrlKey && e.key.toLowerCase() === 'z') {
    e.preventDefault()
    book?.notes?.undo()
  } else if (e.key === 'Escape') {
    // closes what is open; with nothing open, goes to the shelf
    if (isOpen() || notes.selecting) {
      closeAll()
      notes.clearSelection()
    } else void showShelf()
  } else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(e.key)) {
    e.preventDefault()
    animatedTurn(-1)
  }
})

document.addEventListener('dragover', (e) => e.preventDefault())
document.addEventListener('drop', (e) => {
  e.preventDefault()
  const file = e.dataTransfer?.files[0]
  if (file) void openBook(window.quire.pathForFile(file))
})

new ResizeObserver(([entry]) => {
  const cssW = entry.contentRect.width
  const cssH = entry.contentRect.height
  const dev = entry.devicePixelContentBoxSize?.[0]
  const devW = dev ? dev.inlineSize : Math.round(cssW * devicePixelRatio)
  const devH = dev ? dev.blockSize : Math.round(cssH * devicePixelRatio)
  if (!cssW || !cssH) return
  viewport = { cssW, cssH, dpr: devW / cssW }
  renderer.resize(devW, devH, viewport.dpr)
  shelf.resize(cssW, cssH, viewport.dpr)
  scheduleRelayout()
  requestDraw()
}).observe(canvas, { box: 'device-pixel-content-box' })

// ---------------------------------------------------------------- books

async function openBook(path: string) {
  showMessage('Opening…')
  active = null
  book?.marks.flush()
  try {
    const info = await window.quire.openBook(path)
    const source = info.kind === 'pdf' ? await PdfSource.open(info.data) : new ReflowSource()
    const marks = new Marks(path, info.state)
    const ann = info.kind === 'reflow' ? new Annotations(path, info.state.annotations, (sections) => annotationsChanged(sections)) : null
    book = { path, source, count: 0, starts: [], loc: info.state.loc ?? 0, run: -1, complete: false, marks, notes: ann }
    notes.slips = []
    closeAll()
    notes.clearSelection()
    renderer.setPaper(PAPERS[marks.paper] ?? PAPERS.cream)
    settings.refresh()
    document.title = `${info.title} — Quire`
    geo = null
    await relayout()
    if (shelf.visible) hideShelf()
  } catch (err) {
    book = null
    showMessage(`Could not open ${path}\n${(err as Error).message}`)
  }
}

window.quire.onLayoutProgress((lay) => {
  if (!book || lay.run !== book.run || !geo) return
  // After a guessed layout (see the typesetter's layout()), the exact page
  // counts can move every page index: stay at the same place in the text.
  const moved = book.starts.some((s, i) => i < lay.sectionStarts.length && lay.sectionStarts[i] !== s)
  // Use the place the layout was made for while the reader hasn't turned
  // since: re-deriving it from the (guessed) page would drift a page.
  const loc = !moved ? 0 : anchor?.cur === cur ? anchor.loc : pageToLoc(firstVisible())
  const s = Math.floor(loc)
  const shift = moved && s < lay.sectionStarts.length ? lay.sectionStarts[s] - book.starts[s] : 0
  book.count = lay.pageCount
  book.starts = lay.sectionStarts
  book.complete = lay.complete
  if (moved) {
    active = null
    cur = fromPage(locToPage(loc))
    anchor = { loc, cur }
    store.reset(book.source, true, shift)
    resetRibbon()
  }
  pagesChanged()
})

// Reading time counts toward wear while the window is in use (focused, and
// touched in the last few minutes: reading a page takes a while).
const READ_TICK = 1000
setInterval(() => {
  if (book && geo && document.hasFocus() && !document.hidden && performance.now() - lastInput < 180_000)
    book.marks.addReading(book.loc, READ_TICK)
}, READ_TICK)
window.addEventListener('beforeunload', () => book?.marks.flush())

// ---------------------------------------------------------------- notes

let pen: number | null = null // the pen's pointer while it is on the page
const visiblePages = () => (geo?.mode === 'spread' ? [cur - 1, cur] : [cur]).filter(valid)
const sectionOfPage = (i: number) => {
  const st = book!.starts
  let s = st.length - 1
  while (s > 0 && st[s] > i) s--
  return s
}
function visibleRect(index: number): Rect | null {
  if (!geo || active) return null
  if (geo.mode === 'single') return index === cur ? pageRect(0) : null
  return index === cur ? pageRect(1) : index === cur - 1 ? pageRect(0) : null
}
const notes = new Notes({
  pageAt(p) {
    if (!geo || !book || active || riffle) return null
    for (const i of visiblePages()) {
      const r = visibleRect(i)!
      if (p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h) return { index: i, x: (p.x - r.x) * (geo.pageW / r.w), y: (p.y - r.y) * (geo.pageW / r.w) }
    }
    return null
  },
  rectOf: visibleRect,
  visible: visiblePages,
  annotations: () => book?.notes ?? null,
  fresh: (i) => store.fresh(i),
  jumpTo: (loc) => flipTo(fromPage(locToPage(loc))),
  pageW: () => geo?.pageW ?? 1,
})

/** Annotations changed in these sections: draw their pages again. */
function annotationsChanged(sections: number[]) {
  if (!book || !geo) return
  store.invalidate(store.loaded().filter((i) => sections.includes(sectionOfPage(i))))
  notes.redrawing()
  scheduleSlips()
  requestDraw()
}

const exportResult = document.getElementById('export-result') as HTMLDivElement
;(document.getElementById('export-notes') as HTMLButtonElement).onclick = async () => {
  const md = await notes.markdown()
  if (!md) {
    exportResult.textContent = 'Only typeset books (not PDFs) have notes.'
    return
  }
  const saved = await window.quire.exportNotes(md.name, md.text)
  exportResult.textContent = saved ? `Saved to ${saved}` : ''
}

let slipsTimer = 0
function scheduleSlips() {
  clearTimeout(slipsTimer)
  slipsTimer = window.setTimeout(() => {
    if (book?.notes && geo) void notes.refreshSlips(visiblePages()).then(requestDraw)
  }, 120)
}

// ---------------------------------------------------------------- the shelf

const shelfEmpty = document.getElementById('shelf-empty') as HTMLDivElement
const shelf = new Shelf(document.getElementById('shelf') as HTMLCanvasElement, {
  light(t) {
    const a = AMBIENTS[ambient]
    const l = lightFor(lampAt, a, { w: viewport.cssW, h: viewport.cssH }, { x: viewport.cssW / 2, y: viewport.cssH / 2 }, viewport.cssH * 0.4, t)
    // the lamp stands in front of the case, above it: shadows fall back and away from it
    const d = [(lampAt[0] - 0.5) * 1.3, (lampAt[1] - 0.5) * 1.2 - 0.25, 1.7]
    const n = Math.hypot(...d)
    return { dir: d.map((v) => v / n), color: l.color, pool: a.pool, lamp: lampAt, shadow: a.shadow, flicker: a.flicker }
  },
  tilt,
  async open(path) {
    if (book?.path !== path) await openBook(path)
    if (book?.path === path) hideShelf()
  },
  close: () => hideShelf(),
  sound: (name) => (name === 'open' ? sound.open() : sound.slide(name === 'slide-out')),
})
window.quire.onOpenRequest((path) => void openBook(path))
window.quire.onLibraryChanged(() => {
  if (shelf.visible) void shelf.refresh()
})

async function showShelf() {
  closeAll()
  notes.clearSelection()
  preview.hide()
  showMessage(null)
  document.body.classList.add('on-shelf')
  shelfButton.title = 'Back to the book (Esc)'
  await shelf.show()
}
function hideShelf() {
  shelf.hide()
  document.body.classList.remove('on-shelf')
  shelfButton.title = 'Bookshelf (Esc)'
  requestDraw()
}
const shelfButton = document.getElementById('shelf-button') as HTMLButtonElement
shelfButton.onclick = () => {
  if (!shelf.visible) void showShelf()
  else if (book) hideShelf()
}

const settings = initSettings({
  paper: () => book?.marks.paper ?? 'cream',
  wear: () => book?.marks.wearOn ?? true,
  setPaper(id) {
    if (!book) return
    book.marks.setPaper(id)
    renderer.setPaper(PAPERS[id])
    requestDraw()
  },
  setWear(on) {
    book?.marks.setWearOn(on)
    requestDraw()
  },
  ambient: () => ambient,
  setAmbient(id) {
    setAmbient(id)
    void window.quire.setAmbient(id)
  },
  sound: () => sound.settings,
  setSound(s, commit) {
    sound.set(s)
    if (commit) void window.quire.setSound(sound.settings)
  },
})

const typePanel = initTypography(
  () => typography,
  (t) => {
    typography = t
    scheduleRelayout()
  },
  (t) => void window.quire.setTypography(t),
)

function setAmbient(id: string) {
  ambient = AMBIENTS[id] ? id : 'lamp'
  lamp.glow(AMBIENTS[ambient].glow)
  requestDraw()
}

// ---------------------------------------------------------------- light and tilt

const lamp = initLamp(
  lampAt,
  (pos) => {
    lampAt = pos
    requestDraw()
  },
  (pos) => void window.quire.setLamp(pos),
)
window.quire.onAccel(([x, y, z]) => {
  tilt.accel(x, y, z)
  requestDraw()
})
// With a mouse, the view also leans away from the pointer (touch and pen don't count).
window.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse') return
  tilt.pointer((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1)
  requestDraw()
})

/** Hooks for the self-test. */
export const debug = {
  get geo() { return geo },
  get cur() { return cur },
  get marks() { return book?.marks ?? null },
  get light() { return buildScene().light },
  get frames() { return frameCount },
  lampEl: () => lamp.el,
  setTilt(t: { x: number; y: number } | null) {
    tilt.fixed = t
    if (t) tilt.value = { ...t }
    requestDraw()
  },
  setAmbient: (id: string) => setAmbient(id),
  typePanel: () => typePanel.panel,
  get typography() { return typography },
  async setTypography(t: Typography) {
    typography = t
    await relayout()
  },
  /** a point of the ribbon's tail that is on screen */
  get ribbonGrab() { return [...ribbon.pts].reverse().find((q) => q.y < viewport.cssH - 6)! },
  get flutters() { return flutters.length },
  /** a page is moving: a turn, a riffle or leaves flipping by */
  get moving() { return !!active || !!riffle || flutters.length > 0 },
  stacks: () => stacks().list,
  pageToLoc: (p: number) => pageToLoc(p),
  marked: (p: number) => marked(p),
  foldSize: () => foldSize(),
  requestDraw: () => requestDraw(),
  jump(p: number) {
    cur = fromPage(p)
    pagesChanged()
  },
  setPaper: (id: string) => book && (book.marks.setPaper(id), renderer.setPaper(PAPERS[id]), requestDraw()),
  get count() { return book?.count ?? 0 },
  get starts() { return book?.starts ?? [] },
  shelf,
  showShelf: () => showShelf(),
  sound,
  notes,
  get path() { return book?.path ?? null },
  get annotations() { return book?.notes ?? null },
  visibleRect: (i: number) => visibleRect(i),
  sectionOfPage: (i: number) => sectionOfPage(i),
  fresh: (i: number) => store.fresh(i),
  /** the pages on screen are typeset for the current settings */
  visibleReady: () => (geo?.mode === 'spread' ? [cur - 1, cur] : [cur]).filter(valid).every((i) => store.fresh(i)),
  firstVisible: () => firstVisible(),
  get layoutComplete() { return !!book?.complete },
  get active() { return active },
  fps,
  canvas,
  openBook,
  animatedTurn,
  /** The current frame as a PNG data URL (read right after drawing, so no
   *  preserveDrawingBuffer is needed). */
  capture() {
    renderer.draw(buildScene())
    return canvas.toDataURL('image/png')
  },
  async forceMode(mode: Mode | null) {
    forcedMode = mode
    await relayout()
  },
  /** Resolves once nothing moves and all wanted pages are on the GPU. */
  idle() {
    return new Promise<void>((resolve) => {
      const check = () =>
        !active && !taps && !flutters.length && !raf && store.allLoaded() && !store.hasPending() && book && geo ? resolve() : setTimeout(check, 30)
      check()
    })
  },
}

const config = await window.quire.config()
if (config.lamp) {
  lampAt = config.lamp
  lamp.place(lampAt)
}
setAmbient(config.ambient ?? 'lamp')
sound.set({ ...DEFAULT_SOUND, ...config.sound })
if (config.test) sound.mute() // measured, not heard
if (config.type) typography = { ...DEFAULT_TYPE, ...config.type }
shelfEmpty.textContent = `Your shelf is empty.\nBooks you put in ${config.libraryFolder.replace(/^\/home\/[^/]+/, '~')} appear here, and so does every book you open.`
if (config.initialBook) await openBook(config.initialBook)
else await showShelf()
if (config.test) void import('./selftest').then((m) => m.run(config.test!))
