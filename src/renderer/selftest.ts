// `quire --selftest=<dir> book.epub [book.pdf]`: drives the real input
// handlers with synthetic pointer events, saves screenshots and checks the
// reading position after each gesture (offscreen, fixed window size).
// `quire --bench book.epub`: measures frame times fullscreen on the real display.
import { text } from './book/text'
import { debug } from './main'
import type { Vec } from './turn/curl'

const q = window.quire
const log = (...a: unknown[]) => q.log(a.map(String).join(' '))
const raf = () => new Promise<number>((r) => requestAnimationFrame(r))
const frames = async (n: number) => {
  for (let i = 0; i < n; i++) await raf()
}
const shot = async (name: string) => {
  await frames(2)
  await q.screenshot(name, debug.capture())
}
let failures = 0
const check = (ok: boolean, what: string) => {
  if (!ok) failures++
  log(ok ? 'PASS' : 'FAIL', what)
}

function pointer(type: string, p: Vec) {
  debug.canvas.dispatchEvent(
    new PointerEvent(type, { clientX: p.x, clientY: p.y, pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true }),
  )
}

/** Drag through waypoints, one pointermove per frame; shoot at named waypoints. */
async function drag(points: Vec[], shots: Record<number, string> = {}, stepsPer = 14) {
  pointer('pointerdown', points[0])
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1]
    const b = points[k]
    for (let i = 1; i <= stepsPer; i++) {
      pointer('pointermove', { x: a.x + ((b.x - a.x) * i) / stepsPer, y: a.y + ((b.y - a.y) * i) / stepsPer })
      await raf()
    }
    if (shots[k]) await shot(shots[k])
  }
  await frames(6) // hold still, so the release carries no flick velocity
  pointer('pointerup', points[points.length - 1])
  await debug.idle()
}

/** Frame intervals (ms) while a page is moving during 'work' (idle frames,
 *  when background loading is allowed to run, don't count). */
async function measure(work: () => Promise<void>) {
  const intervals: number[] = []
  let on = true
  let prev = 0
  const loop = (t: number) => {
    if (debug.moving) {
      if (prev) intervals.push(t - prev)
      prev = t
    } else prev = 0
    if (on) requestAnimationFrame(loop)
  }
  requestAnimationFrame(loop)
  await work()
  on = false
  return intervals
}

function report(name: string, intervals: number[]) {
  const s = debug.fps.stats(intervals)
  if (s) log(`BENCH ${name}: ${s.fps.toFixed(1)} fps avg, p95 ${s.p95Ms.toFixed(1)} ms, worst ${s.worstMs.toFixed(1)} ms over ${s.frames} frames`)
}

/** Typesetting review: chapter openings and the typography settings. */
async function typeShots() {
  await debug.idle()
  for (let t = 0; t < 100 && !debug.layoutComplete; t++) await new Promise((r) => setTimeout(r, 100))
  const at = async (name: string, page: number) => {
    debug.jump(page)
    await debug.idle()
    await shot(name)
  }
  const chapter = () => debug.starts[3] // CHAPTER II
  await at('t00-chapter', chapter())
  await at('t01-text', chapter() + 2)
  const variants: [string, Partial<typeof debug.typography>][] = [
    ['t02-lora-big', { font: 'Lora', size: 1.25 }],
    ['t03-wide-margins-leading', { margins: 1.6, leading: 1.75 }],
    ['t04-book-font-small', { font: '', size: 0.85, margins: 0.7 }],
    ['t05-baskerville', { font: 'Libre Baskerville' }],
  ]
  const base = { ...debug.typography }
  for (const [name, v] of variants) {
    await debug.setTypography({ ...base, ...v })
    for (let t = 0; t < 100 && !debug.layoutComplete; t++) await new Promise((r) => setTimeout(r, 100))
    await at(name, chapter() + 2)
  }
}

export async function run(mode: 'selftest' | 'poses' | 'bench' | 'type' | 'shelf') {
  try {
    if (mode === 'bench') await bench()
    else if (mode === 'poses') {
      await debug.idle()
      for (let t = 0; t < 100 && !debug.layoutComplete; t++) await new Promise((r) => setTimeout(r, 100))
      debug.jump(42) // the "Father William" spread of the user's screenshot (alice.epub, 1280x820)
      await debug.idle()
      await shot('g00-idle')
      await poseShots(debug.geo!)
    }
    else if (mode === 'shelf') await phase6()
    else if (mode === 'type') {
      await phase4()
      q.memory('after phase 4')
      await typeShots()
      q.memory('after the type shots')
      await phase5()
    }
    else await selftest()
    q.memory('at end')
  } catch (err) {
    failures++
    log('FAIL exception', (err as Error).stack ?? err)
  }
  log(failures ? `SELFTEST FAILED (${failures})` : 'SELFTEST OK')
  q.quit()
}

async function bench() {
  // Wait for the compositor to settle the window size and for pages to load.
  let size = ''
  for (let stable = 0; stable < 20; ) {
    await debug.idle()
    const now = `${innerWidth}x${innerHeight}`
    stable = now === size ? stable + 1 : 0
    size = now
    await new Promise((r) => setTimeout(r, 100))
  }
  const g = debug.geo!
  const W = g.pageW
  const H = g.pageH
  const start = { x: g.x0 + 1.95 * W, y: g.y0 + 0.9 * H }
  log(`bench: window ${size}, ${g.mode}, page ${W.toFixed(0)}x${H.toFixed(0)} css px @${g.dpr}`)
  q.memory('idle, book open')
  report('8 cached turns (back and forth, no page loads)', await measure(async () => {
    for (let i = 0; i < 8; i++) {
      debug.animatedTurn(i % 2 ? -1 : 1)
      while (debug.active) await raf()
    }
  }))
  await debug.idle()
  const from = debug.cur
  report('8 animated turns', await measure(async () => {
    for (let i = 0; i < 8; i++) {
      debug.animatedTurn(1)
      while (debug.active) await raf()
    }
  }))
  log(`  (pages ${from} -> ${debug.cur})`)
  report('3 slow drags', await measure(async () => {
    for (let i = 0; i < 3; i++)
      await drag([start, { x: start.x - W, y: start.y - 0.15 * H }, { x: start.x - 1.8 * W, y: start.y }], {}, 40)
  }))
  report('riffle through the right stack and back (2 s)', await measure(async () => {
    const b0 = { x: g.x0 + W + 0.05 * W, y: g.y0 + H + 4 }
    pointer('pointerdown', b0)
    for (let i = 1; i <= 120; i++) {
      const f = i <= 60 ? i / 60 : (120 - i) / 60
      pointer('pointermove', { x: b0.x + f * 0.9 * W, y: b0.y })
      await raf()
    }
    pointer('pointerup', b0)
    while (debug.moving) await raf()
  }))
  await debug.idle()
  debug.setPaper('recycled')
  await debug.idle()
  report('8 animated turns, recycled paper (fibres + ink bleed)', await measure(async () => {
    for (let i = 0; i < 8; i++) {
      debug.animatedTurn(i % 2 ? -1 : 1)
      while (debug.active) await raf()
    }
  }))
  debug.setPaper('cream')
  debug.setAmbient('candle')
  await debug.idle()
  report('8 animated turns, candle light (flicker)', await measure(async () => {
    for (let i = 0; i < 8; i++) {
      debug.animatedTurn(i % 2 ? -1 : 1)
      while (debug.active) await raf()
    }
  }))
  debug.setTilt({ x: 0.1, y: 0.05 })
  report('8 animated turns, tilted view (parallax)', await measure(async () => {
    for (let i = 0; i < 8; i++) {
      debug.animatedTurn(i % 2 ? -1 : 1)
      while (debug.active) await raf()
    }
  }))
  debug.setTilt({ x: 0, y: 0 })
  debug.setAmbient('lamp')

  // The shelf: glide along the case and back, then pull books out.
  await debug.showShelf()
  const s = debug.shelf
  await new Promise((r) => setTimeout(r, 2500)) // spines painted
  log(`shelf: ${s.count} books`)
  const glide = async () => {
    const out: number[] = []
    let prev = 0
    const t0 = performance.now()
    s.step(1)
    while (performance.now() - t0 < 4000) {
      if (performance.now() - t0 > 2000 && out.length && prev && Math.abs(s.pan) > 1) s.step(-1)
      const t = await raf()
      if (prev) out.push(t - prev)
      prev = t
    }
    return out
  }
  report('shelf: gliding along 2 shelves of books', await glide())
  const pulls: number[] = []
  for (let i = 0; i < 4; i++) {
    const b = s.layout!.books.filter((p) => !p.face)[10 + i * 7]
    const camD = Math.max(innerWidth, innerHeight) * 2.2
    const w = 1 - (b.pos[2] + b.W / 2) / camD
    s.tap(innerWidth / 2 + (b.pos[0] - s.pan - innerWidth / 2) / w, innerHeight / 2 + (b.pos[1] - innerHeight / 2) / w)
    let prev = 0
    for (let f = 0; f < 50; f++) {
      const t = await raf()
      if (prev) pulls.push(t - prev)
      prev = t
    }
  }
  report('shelf: pulling 4 books out', pulls)
  q.memory('shelf open')
}

async function selftest() {
  {
    await debug.idle()
    let g = debug.geo!
    log(`book: ${debug.count} pages, ${g.mode}, page ${g.pageW.toFixed(1)}x${g.pageH.toFixed(1)} css px @${g.dpr}, ready after ${(performance.now() / 1000).toFixed(1)} s`)
    q.memory('after open')
    await shot('01-spread-idle')

    // Forward turn of the right page, grabbed near its lower corner.
    const W = g.pageW
    const H = g.pageH
    const rx = g.x0 + W
    const start = { x: rx + 0.95 * W, y: g.y0 + 0.9 * H }
    await drag(
      [start, { x: start.x - 0.12 * W, y: start.y - 0.07 * H }, { x: start.x - W, y: start.y - 0.15 * H }, { x: start.x - 1.7 * W, y: start.y - 0.03 * H }],
      { 1: '02-corner-peek', 2: '03-mid-turn', 3: '04-late-turn' },
    )
    check(debug.cur === 2, `drag past the middle turns the page (cur=${debug.cur})`)
    await shot('05-after-turn')

    // Lift the left page a little and let go: it must fall back.
    const lstart = { x: g.x0 + 0.1 * W, y: g.y0 + 0.5 * H }
    await drag([lstart, { x: lstart.x + 0.35 * W, y: lstart.y - 0.05 * H }], { 1: '06-back-lift' })
    check(debug.cur === 2, `small lift springs back (cur=${debug.cur})`)

    // Quick flick: short distance, high speed.
    pointer('pointerdown', start)
    for (let i = 1; i <= 4; i++) {
      pointer('pointermove', { x: start.x - i * 40, y: start.y })
      await raf()
    }
    pointer('pointerup', { x: start.x - 160, y: start.y })
    await debug.idle()
    check(debug.cur === 4, `fast flick turns the page (cur=${debug.cur})`)

    // Keyboard turn, caught mid-flight.
    debug.animatedTurn(1)
    await frames(12)
    await q.screenshot('07-key-mid-turn', debug.capture())
    await debug.idle()
    check(debug.cur === 6, `arrow key turns the page (cur=${debug.cur})`)

    // Tap on the outer edge of the left page goes back.
    pointer('pointerdown', { x: g.x0 + 0.1 * W, y: g.y0 + 0.5 * H })
    pointer('pointerup', { x: g.x0 + 0.1 * W, y: g.y0 + 0.5 * H })
    await debug.idle()
    check(debug.cur === 4, `tap on left edge goes back (cur=${debug.cur})`)

    await poseShots(g)
    check(debug.cur === 4, `poses leave the page in place (cur=${debug.cur})`)

    await phase2(g)

    await phase3(g)

    await phase4()

    await phase5()

    // Single-page mode.
    debug.marks!.setRibbon(debug.pageToLoc(debug.cur - 1))
    await debug.forceMode('single')
    await debug.idle()
    g = debug.geo!
    const before = debug.cur
    await shot('08-single-idle')
    const s0 = { x: g.x0 + 0.9 * g.pageW, y: g.y0 + 0.75 * g.pageH }
    await drag([s0, { x: s0.x - 0.6 * g.pageW, y: s0.y - 0.1 * g.pageH }, { x: s0.x - 0.95 * g.pageW, y: s0.y }], { 1: '09-single-forward' })
    check(debug.cur === before + 1, `single: forward drag (cur ${before} -> ${debug.cur})`)
    const b0 = { x: g.x0 + 0.1 * g.pageW, y: g.y0 + 0.6 * g.pageH }
    await drag([b0, { x: b0.x + 0.3 * g.pageW, y: b0.y }, { x: b0.x + 0.75 * g.pageW, y: b0.y }], { 1: '10-single-back' })
    check(debug.cur === before, `single: backward drag (cur=${debug.cur})`)
    // riffle forward on the single page's stack, along its outer edge
    const so = { x: g.x0 + g.pageW + 3, y: g.y0 + 0.05 * g.pageH }
    await drag([so, { x: so.x, y: g.y0 + 0.3 * g.pageH }], { 1: '10b-single-riffle' })
    check(debug.cur > before + 5, `single: riffle forward (cur ${before} -> ${debug.cur})`)
    await debug.forceMode(null)
    for (let t = 0; t < 100 && !debug.layoutComplete; t++) await new Promise((r) => setTimeout(r, 100))
    check(debug.layoutComplete, `background typesetting finished (${debug.count} pages)`)

    // PDF
    const pdf = (await q.config()).books.find((b) => b.toLowerCase().endsWith('.pdf'))
    if (pdf) {
      await debug.openBook(pdf)
      await debug.idle()
      g = debug.geo!
      log(`pdf: ${debug.count} pages`)
      for (let i = 0; i < 6; i++) {
        debug.animatedTurn(1)
        await debug.idle()
      }
      const p = { x: g.x0 + 1.95 * g.pageW, y: g.y0 + 0.85 * g.pageH }
      await drag([p, { x: p.x - 0.9 * g.pageW, y: p.y - 0.2 * g.pageH }, { x: p.x - 0.2 * g.pageW, y: p.y }], { 1: '11-pdf-mid-turn' })
      await shot('12-pdf-idle')
    }
  }
}

/** Canvas plus the riffle preview card on top of it (the card is HTML). */
async function shotWithPreview(name: string) {
  await frames(2)
  const img = new Image()
  img.src = debug.capture()
  await img.decode()
  const c = document.createElement('canvas')
  c.width = img.width
  c.height = img.height
  const g = c.getContext('2d')!
  g.drawImage(img, 0, 0)
  const el = document.getElementById('preview')!
  if (!el.hidden) {
    const r = el.getBoundingClientRect()
    const k = img.width / innerWidth
    g.shadowColor = 'rgba(0,0,0,0.5)'
    g.shadowBlur = 24
    g.drawImage(el.querySelector('canvas')!, r.x * k, r.y * k, r.width * k, r.height * k)
    g.shadowBlur = 0
    g.fillStyle = '#eee'
    g.font = `${14 * k}px serif`
    g.fillText(el.textContent ?? '', (r.x + r.width / 2 - 20) * k, (r.y + r.height + 20) * k)
  }
  await q.screenshot(name, c.toDataURL('image/png'))
}

type G = NonNullable<typeof debug.geo>

/** Dog-ears, page stacks + riffle, ribbon, persistence, paper, wear. Starts and ends at cur = 4 (spread). */
async function phase2(g: G) {
  const W = g.pageW
  const H = g.pageH
  const spine = g.x0 + W
  const m = () => debug.marks!

  // Dog-ear: pull the right page's top outer corner a little inward and down.
  const c0 = { x: spine + 0.96 * W, y: g.y0 + 0.04 * W }
  const pull = [c0, { x: c0.x - 0.07 * W, y: c0.y + 0.09 * W }]
  await drag(pull, { 1: '13-dogear-pull' })
  check(debug.marked(4) && debug.cur === 4, `short diagonal corner pull folds a dog-ear (marks ${m().bookmarks.length}, cur=${debug.cur})`)
  await shot('14-dogear')
  debug.animatedTurn(1)
  await frames(14)
  await shot('15-dogear-turning')
  await debug.idle()
  await shot('16-dogear-sheet-back')
  debug.animatedTurn(-1)
  await debug.idle()
  pointer('pointerdown', { x: spine + W - 0.03 * W, y: g.y0 + 0.03 * W })
  pointer('pointerup', { x: spine + W - 0.03 * W, y: g.y0 + 0.03 * W })
  await debug.idle()
  check(!debug.marked(4) && debug.cur === 4, `tapping the dog-ear unfolds it (cur=${debug.cur})`)
  await drag(pull)
  check(debug.marked(4), 'dog-ear folded again')

  // Riffle: along the bottom edge of the right stack, then the outer edge of the left one.
  for (let t = 0; t < 100 && !debug.layoutComplete; t++) await new Promise((r) => setTimeout(r, 100))
  const last = debug.count - 1
  const b0 = { x: spine + 0.05 * W, y: g.y0 + H + 4 }
  const expect1 = Math.round(4 + 0.5 * (last - 4))
  pointer('pointerdown', b0)
  for (let i = 1; i <= 20; i++) {
    pointer('pointermove', { x: b0.x + ((0.5 - 0.05) * W * i) / 20, y: b0.y })
    await raf()
    if (i === 12) await shotWithPreview('17-riffle')
  }
  await frames(10)
  await shotWithPreview('18-riffle-hold')
  pointer('pointerup', { x: spine + 0.5 * W, y: b0.y })
  await debug.idle()
  const fromPage = (p: number) => (p % 2 ? p + 1 : p)
  check(debug.cur === fromPage(expect1), `riffle along the right stack lands mid-book (cur=${debug.cur}, expected ${fromPage(expect1)})`)
  await shot('19-stacks-middle')
  const mid = debug.cur
  const l0 = { x: g.x0 - 3, y: g.y0 + 0.02 * H }
  await drag([l0, { x: l0.x, y: g.y0 + 0.5 * H }], {}, 20)
  const expect2 = fromPage(Math.round(mid - 0.5 * mid))
  check(debug.cur === expect2, `riffle down the left stack's edge goes back (cur=${debug.cur}, expected ${expect2})`)

  // Ribbon: unplaced, it hangs from the back of the book and never jumps.
  // Dragging its tail up onto the open pages lays it here.
  await shot('20-ribbon-in-stack')
  const here = debug.cur
  let grab = debug.ribbonGrab
  await drag([grab, { x: grab.x + 10, y: g.y0 + 0.6 * H }], { 1: '20b-ribbon-drag-onto-page' }, 10)
  const rib = () => m().ribbon ?? NaN
  check(debug.cur === here && Math.abs(rib() - debug.pageToLoc(here - 1)) < 1e-9, `dragging the ribbon onto the page puts it here, no jump (cur=${debug.cur}, ribbon ${rib().toFixed(3)})`)
  await frames(20)
  await shot('21-ribbon-here')
  for (let i = 0; i < 3; i++) {
    debug.animatedTurn(1)
    await frames(i === 2 ? 10 : 2)
    if (i === 2) await shot('22-ribbon-sway')
    await debug.idle()
  }
  check(debug.cur === here + 6, `three turns on (cur=${debug.cur})`)
  // Long-press with a jittery finger moves it to this spread.
  grab = debug.ribbonGrab
  pointer('pointerdown', grab)
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 80))
    pointer('pointermove', { x: grab.x + (i % 2 ? 5 : -4), y: grab.y + (i % 3) * 3 })
  }
  pointer('pointerup', grab)
  await debug.idle()
  check(debug.cur === here + 6 && Math.abs(rib() - debug.pageToLoc(here + 5)) < 1e-9, `jittery long-press moves the ribbon here (cur=${debug.cur}, ribbon ${rib().toFixed(3)})`)
  for (let i = 0; i < 3; i++) {
    debug.animatedTurn(-1)
    await debug.idle()
  }
  grab = debug.ribbonGrab
  await drag([grab, { x: grab.x + 20, y: grab.y + 50 }], { 1: '23-ribbon-pull' }, 10)
  await debug.idle()
  check(debug.cur === here + 6, `pulling the ribbon down jumps to its page (cur=${debug.cur}, expected ${here + 6})`)

  // Stacks at the very end.
  const o0 = { x: spine + W + 3, y: g.y0 + 0.02 * H }
  await drag([o0, { x: o0.x, y: g.y0 + H - 1 }], {}, 20)
  check(debug.cur === fromPage(last), `riffle to the end (cur=${debug.cur})`)
  await shot('24-stacks-end')

  // Everything above was saved: reopen the book and find it again.
  const path = (await q.config()).books[0]
  const saved = { marks: [...m().bookmarks], ribbon: m().ribbon }
  await debug.openBook(path)
  await debug.idle()
  check(
    JSON.stringify(m().bookmarks) === JSON.stringify(saved.marks) && m().ribbon === saved.ribbon,
    `reopened book keeps dog-ears and ribbon (${m().bookmarks.length} dog-ear(s), ribbon ${rib().toFixed(3)})`,
  )

  // Back to the dog-eared spread for the paper and wear shots.
  debug.jump(4)
  await debug.idle()
  for (const id of ['cream', 'paperback', 'glossy', 'recycled']) {
    debug.setPaper(id)
    await debug.idle()
    await shot(`25-paper-${id}`)
    const at = { x: spine + 0.95 * W, y: g.y0 + 0.85 * H }
    await drag([at, { x: at.x - 0.75 * W, y: at.y - 0.2 * H }, { x: at.x - 0.01 * W, y: at.y }], { 1: `26-paper-${id}-turning` })
  }
  debug.setPaper('cream')

  // Wear: a long read here, and pages turned many times.
  m().addReading(debug.pageToLoc(3), 25 * 60_000)
  for (let p = 0; p < 30; p++) for (let k = 0; k < (p < 8 ? 14 : 4); k++) m().addTurn(debug.pageToLoc(p))
  debug.requestDraw()
  await debug.idle()
  await shot('27-wear-on')
  m().setWearOn(false)
  debug.requestDraw()
  await debug.idle()
  await shot('28-wear-off')
  m().setWearOn(true)
  check(debug.cur === 4, `phase 2 checks end on the dog-eared spread (cur=${debug.cur})`)
}

/** Finger-style poses (shadow review): grab anywhere, pull at angles, then
 *  drag back so the page stays put. */
async function poseShots(g: NonNullable<typeof debug.geo>) {
  const W = g.pageW
  const H = g.pageH
  const L0 = g.x0
  const R0 = g.x0 + W
  const poses: [string, Vec, Vec][] = [
    ['g01-interior-grab', { x: R0 + 0.5 * W, y: g.y0 + 0.5 * H }, { x: -0.55 * W, y: 0 }],
    ['g02-top-corner-down', { x: R0 + 0.95 * W, y: g.y0 + 0.05 * H }, { x: -0.6 * W, y: 0.3 * H }],
    ['g03-bottom-corner-up', { x: R0 + 0.95 * W, y: g.y0 + 0.95 * H }, { x: -0.4 * W, y: -0.45 * H }],
    ['g04-edge-past-spine', { x: R0 + 0.97 * W, y: g.y0 + 0.6 * H }, { x: -1.25 * W, y: -0.1 * H }],
    ['g05-small-lift', { x: R0 + 0.97 * W, y: g.y0 + 0.7 * H }, { x: -0.15 * W, y: -0.02 * H }],
    ['g06-back-edge', { x: L0 + 0.05 * W, y: g.y0 + 0.5 * H }, { x: 0.45 * W, y: 0 }],
    ['g07-back-bottom-corner', { x: L0 + 0.05 * W, y: g.y0 + 0.95 * H }, { x: 0.5 * W, y: -0.3 * H }],
    ['g08-back-mid-turn', { x: L0 + 0.05 * W, y: g.y0 + 0.4 * H }, { x: 1.0 * W, y: -0.05 * H }],
    // the pose from the user's screenshot (2026-11-13): top corner pulled far down and in
    ['g09-top-corner-far-down', { x: R0 + 0.99 * W, y: g.y0 + 0.01 * H }, { x: -0.6 * W, y: 0.47 * H }],
  ]
  for (const [name, at, by] of poses) {
    const to = { x: at.x + by.x, y: at.y + by.y }
    await drag([at, to, { x: at.x + by.x * 0.02, y: at.y }], { 1: name })
  }
}

async function pixels(): Promise<ImageData> {
  const img = new Image()
  img.src = debug.capture()
  await img.decode()
  const c = document.createElement('canvas')
  c.width = img.width
  c.height = img.height
  const g = c.getContext('2d')!
  g.drawImage(img, 0, 0)
  return g.getImageData(0, 0, c.width, c.height)
}

/** Lamp, ambient modes, tilt parallax. Starts and ends at cur = 4 with the default light. */
async function phase3(g: G) {
  const W = g.pageW
  const H = g.pageH
  const spine = g.x0 + W
  const at = { x: spine + 0.95 * W, y: g.y0 + 0.85 * H }
  const curlShot = (name: string) => drag([at, { x: at.x - 0.7 * W, y: at.y - 0.25 * H }, { x: at.x - 0.01 * W, y: at.y }], { 1: name })

  // Drag the lamp knob from the upper left to the upper right: the light swings over.
  const el = debug.lampEl()
  const lampPtr = (type: string, x: number, y: number) =>
    el.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 9, pointerType: 'touch', isPrimary: true, bubbles: true }))
  await curlShot('30-lamp-upper-left')
  const before = debug.light.dir
  const r = el.getBoundingClientRect()
  const c0 = { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  lampPtr('pointerdown', c0.x, c0.y)
  for (let i = 1; i <= 10; i++) {
    lampPtr('pointermove', c0.x + ((0.86 * innerWidth - c0.x) * i) / 10, c0.y)
    await raf()
  }
  lampPtr('pointerup', 0.86 * innerWidth, c0.y)
  await debug.idle()
  const after = debug.light.dir
  check(before[0] < -0.2 && after[0] > 0.2, `dragging the lamp knob swings the light (x ${before[0].toFixed(2)} -> ${after[0].toFixed(2)})`)
  await curlShot('31-lamp-upper-right')
  const saved = (await q.config()).lamp
  check(!!saved && Math.abs(saved[0] - 0.86) < 0.02, `lamp position is saved (${saved?.map((v) => v.toFixed(2))})`)
  // Lamp low, below the book: long shadows upward.
  lampPtr('pointerdown', 0.86 * innerWidth, c0.y)
  lampPtr('pointermove', 0.5 * innerWidth, innerHeight - 10)
  lampPtr('pointerup', 0.5 * innerWidth, innerHeight - 10)
  await debug.idle()
  await curlShot('32-lamp-below')

  // Ambient modes, chosen in the settings panel.
  for (const id of ['daylight', 'candle', 'night', 'lamp']) {
    ;(document.querySelector(`#settings .modes button[data-id="${id}"]`) as HTMLButtonElement).click()
    await debug.idle()
    await shot(`33-ambient-${id}`)
    await curlShot(`34-ambient-${id}-curl`)
    if (id === 'candle') {
      // the flame keeps flickering while nothing else moves, at about 30 fps
      const f0 = debug.frames
      await new Promise((r) => setTimeout(r, 1000))
      const n = debug.frames - f0
      check(n >= 20 && n <= 40, `candle flickers at ~30 fps while idle (${n} frames in 1 s)`)
    }
  }
  check((await q.config()).ambient === 'lamp', 'ambient mode is saved')
  const f0 = debug.frames
  await new Promise((r) => setTimeout(r, 1000))
  check(debug.frames - f0 <= 3, `warm lamp: no frames drawn while idle (${debug.frames - f0})`)

  // Tilt parallax: lifted paper, stacks and shadows shift; flat text must not.
  const region = { x: Math.round(g.x0 + 0.15 * W), y: Math.round(g.y0 + 0.2 * H), w: Math.round(0.6 * W), h: Math.round(0.5 * H) }
  const text = async () => {
    const im = await pixels()
    const out: number[] = []
    for (let y = region.y; y < region.y + region.h; y++)
      for (let x = region.x; x < region.x + region.w; x++) out.push(im.data[(y * im.width + x) * 4 + 1])
    return out
  }
  const tilts: [string, { x: number; y: number }][] = [['left', { x: -0.12, y: 0 }], ['right', { x: 0.12, y: 0 }], ['up', { x: 0, y: -0.12 }], ['down', { x: 0, y: 0.12 }]]
  const texts: number[][] = []
  for (const [name, t] of tilts) {
    debug.setTilt(t)
    await debug.idle()
    texts.push(await text())
    await curlShot(`35-tilt-${name}`)
  }
  debug.setTilt(null)
  let maxDiff = 0
  for (let i = 0; i < texts[0].length; i++) maxDiff = Math.max(maxDiff, Math.abs(texts[0][i] - texts[1][i]), Math.abs(texts[2][i] - texts[3][i]))
  check(maxDiff <= 12, `text on a flat page does not move under tilt (max pixel change ${maxDiff})`)

  // back to the default lamp
  const r2 = el.getBoundingClientRect()
  lampPtr('pointerdown', r2.x + 15, r2.y + 15)
  lampPtr('pointermove', 0.2 * innerWidth, 0.05 * innerHeight)
  lampPtr('pointerup', 0.2 * innerWidth, 0.05 * innerHeight)
  await debug.idle()
  check(debug.cur === 4, `phase 3 checks end where they started (cur=${debug.cur})`)
}

/** Phase 4: typesetting. */
async function phase4() {
  for (let t = 0; t < 150 && !debug.layoutComplete; t++) await new Promise((r) => setTimeout(r, 100))
  const c = await q.typesetCheck(3) // CHAPTER II of alice.epub
  log(`typeset: ${c.set}/${c.paragraphs} paragraphs by Knuth-Plass, ${c.lines} lines, ${c.hyphens} hyphenated, line ends off by ${c.mean.toFixed(2)} px on average, worst ${c.worst.toFixed(2)} px`)
  check(c.set > c.paragraphs * 0.6, 'most paragraphs are set by Knuth-Plass')
  check(c.worst < 2, `justified lines end at the column edge (worst ${c.worst.toFixed(2)} px)`)
  check(c.hyphens > 0, 'words are hyphenated')
  check(c.opener, 'the chapter opens with a drop cap')
  check(c.bundled, 'the text is set in the bundled Alegreya')

  // A typography change shows up quickly, at the same place in the text.
  debug.jump(debug.starts[9] + 4)
  await debug.idle()
  const loc = debug.pageToLoc(debug.firstVisible()) // what the reader keeps: the start of the spread
  const base = { ...debug.typography }
  const t0 = performance.now()
  await debug.setTypography({ ...base, size: 1.2 })
  while (!debug.visibleReady()) await frames(1)
  const ms = performance.now() - t0
  const shown = () => [debug.pageToLoc(debug.firstVisible()), debug.pageToLoc(debug.cur + 1)]
  const [a, b] = shown()
  const loc2 = (a + b) / 2
  log(`typography change on screen after ${ms.toFixed(0)} ms (loc ${loc.toFixed(3)} -> ${loc2.toFixed(3)})`)
  check(ms < 1500, `typography change is live (${ms.toFixed(0)} ms)`)
  check(a <= loc && loc < b, `the reading place stays on screen after a typography change (${loc.toFixed(3)} in ${a.toFixed(3)}..${b.toFixed(3)})`)
  await shot('40-type-bigger')
  for (let t = 0; t < 150 && !debug.layoutComplete; t++) await new Promise((r) => setTimeout(r, 100))
  await debug.idle()
  const [a3, b3] = shown()
  check(a3 <= loc && loc < b3, `the place holds when exact page numbers arrive (${loc.toFixed(3)} in ${a3.toFixed(3)}..${b3.toFixed(3)})`)
  await debug.setTypography(base)
  await debug.idle()
}

// ---------------------------------------------------------------- phase 5

function penEvent(type: string, p: Vec, extra: PointerEventInit = {}) {
  debug.canvas.dispatchEvent(
    new PointerEvent(type, { clientX: p.x, clientY: p.y, pointerId: 9, pointerType: 'pen', isPrimary: true, bubbles: true, pressure: 0.6, buttons: type === 'pointerup' ? 0 : 1, ...extra }),
  )
}
async function penStroke(pts: Vec[], extra: PointerEventInit = {}) {
  penEvent('pointerdown', pts[0], extra)
  for (const p of pts.slice(1)) {
    penEvent('pointermove', p, { ...extra, pressure: 0.3 + 0.5 * Math.random() })
    await raf()
  }
  penEvent('pointerup', pts[pts.length - 1], { ...extra, buttons: 0 })
  await wait(400)
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function pagesDrawn() {
  await wait(300) // the typesetter takes the change, then the pages are queued again
  for (let t = 0; t < 200; t++) {
    const v = [debug.cur - 1, debug.cur].filter((i) => debug.visibleRect(i))
    if (v.every((i) => debug.fresh(i))) break
    await frames(1)
  }
  await debug.idle()
}
/** Turns to the spread showing 'needle' in a section; its screen point. */
async function reveal(section: number, needle: string) {
  const at = await text.find(section, needle)
  if (at === null) return null
  for (let p = debug.starts[section]; p < (debug.starts[section + 1] ?? debug.count); p += 2) {
    debug.jump(p)
    await debug.idle()
    const s = await screenOf(section, at, at + needle.length)
    if (s) return s
  }
  return null
}

/** Screen centre of characters [start, end) of a section, on the open spread. */
async function screenOf(section: number, start: number, end: number) {
  const pages = [debug.cur - 1, debug.cur]
  const list = await text.rects(section, start, end, pages)
  for (const { index, rects } of list) {
    const pr = debug.visibleRect(index)
    if (pr && rects[0]) return { x: pr.x + rects[0].x + rects[0].w / 2, y: pr.y + rects[0].y + rects[0].h / 2, h: rects[0].h, index, r: rects[0], pr }
  }
  return null
}
async function sample(p: Vec) {
  const img = new Image()
  img.src = debug.capture()
  await img.decode()
  const c = document.createElement('canvas')
  c.width = img.width
  c.height = img.height
  const g = c.getContext('2d')!
  g.drawImage(img, 0, 0)
  const d = devicePixelRatio
  return [...g.getImageData(Math.round(p.x * d), Math.round(p.y * d), 1, 1).data.slice(0, 3)]
}
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('#sel-menu button, #card button')].find((b) => b.textContent === label || b.title === label)

async function phase5() {
  const notes = () => debug.annotations!
  const sec = 3 // CHAPTER II of alice.epub
  debug.jump(debug.starts[sec])
  await debug.idle()
  const before = notes().list.length

  // Long press on a word, drag to a later word: a selection and its menu.
  const a = await text.find(sec, 'Curiouser')
  const b = await text.find(sec, 'cried')
  const pa = a !== null && (await screenOf(sec, a, a + 9))
  const pb = b !== null && (await screenOf(sec, b, b + 5))
  check(!!pa && !!pb, 'found words on the chapter page')
  if (!pa || !pb) return
  pointer('pointerdown', pa)
  await wait(650)
  for (let i = 1; i <= 8; i++) {
    pointer('pointermove', { x: pa.x + ((pb.x - pa.x) * i) / 8, y: pa.y + ((pb.y - pa.y) * i) / 8 })
    await wait(30)
  }
  await wait(200)
  pointer('pointerup', pb)
  await wait(300)
  const menu = document.getElementById('sel-menu')!
  check(!menu.hidden, 'a long press and drag selects text and offers a menu')
  await q.windowShot('50-selection-menu')

  // Highlight it: drawn into the page.
  const blank = await sample({ x: pa.x, y: pa.y })
  button('Highlight yellow')!.click()
  await pagesDrawn()
  const hl = notes().list.find((x) => x.kind === 'highlight')
  check(!!hl && /Curiouser and curiouser/.test(hl.text), `the highlight holds the words ("${hl?.text}")`)
  const lit = await sample({ x: pa.x, y: pa.y + pa.h * 0.25 })
  log(`highlight pixel ${blank} -> ${lit}`)
  check(lit[2] < blank[2] - 25, 'the highlight is drawn into the page')
  await shot('51-highlight')

  // Tap the highlight, write a note: a paper slip appears at the page edge.
  pointer('pointerdown', pa)
  pointer('pointerup', pa)
  await wait(300)
  button('Note')!.click()
  await wait(100)
  const area = document.querySelector<HTMLTextAreaElement>('#card textarea')
  check(!!area, 'Note opens a paper slip to write on')
  if (area) area.value = 'Alice grows: a telescope of a girl.'
  await q.windowShot('52-note-card')
  button('Done')!.click()
  await wait(500)
  check(notes().list.some((x) => x.note.startsWith('Alice grows')), 'the note is saved')
  check(debug.notes.slips.length === 1, `a note slip sticks out of the page (${debug.notes.slips.length})`)
  await shot('53-note-slip')

  // Pen: margin writing becomes ink anchored to its line.
  const right = debug.visibleRect(debug.cur)!
  const mx = right.x + right.w - 22
  const my = right.y + right.h * 0.4
  const squiggle = Array.from({ length: 24 }, (_, i) => ({ x: mx - 8 + 16 * Math.sin(i / 3), y: my + i * 2.2 }))
  await penStroke(squiggle)
  const ink = notes().list.filter((x) => x.kind === 'ink')
  check(ink.length === 1 && ink[0].ink?.side === 'right', `a pen stroke in the margin is kept as ink (${ink.map((x) => x.ink?.side)})`)
  await pagesDrawn()
  await shot('54-ink')

  // A palm on the page right after writing doesn't turn the page.
  const at = debug.cur
  await drag([{ x: right.x + right.w * 0.9, y: right.y + right.h * 0.8 }, { x: right.x + right.w * 0.2, y: right.y + right.h * 0.75 }], {}, 4)
  check(debug.cur === at, 'a touch while the pen is near is ignored (palm rejection)')
  await wait(800)

  // Underlining a line with the pen highlights it.
  const c = await text.find(sec, 'good English')
  const pc = c !== null && (await screenOf(sec, c, c + 11))
  if (pc) {
    const y = pc.y + pc.h * 0.55
    const n0 = notes().list.filter((x) => x.kind === 'highlight').length
    await penStroke(Array.from({ length: 12 }, (_, i) => ({ x: pc.x - 30 + i * 6, y: y + Math.sin(i) * 0.6 })))
    const hs = notes().list.filter((x) => x.kind === 'highlight')
    check(hs.length === n0 + 1, `a pen underline becomes a highlight ("${hs.at(-1)?.text}")`)
  } else check(false, 'found the line to underline')

  // The eraser end takes the ink away; Ctrl+Z brings it back.
  await penStroke(Array.from({ length: 16 }, (_, i) => ({ x: mx - 14 + i * 2, y: my + i * 3.3 })), { button: 5, buttons: 32 })
  check(!notes().list.some((x) => x.kind === 'ink'), 'the eraser removes the ink')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }))
  await wait(200)
  check(notes().list.some((x) => x.kind === 'ink'), 'Ctrl+Z brings it back')

  // Dictionary.
  const pt = await reveal(sec, 'telescope')
  if (pt) {
    debug.canvas.dispatchEvent(new MouseEvent('dblclick', { clientX: pt.x, clientY: pt.y, bubbles: true }))
    await wait(400)
    button('Define')?.click()
    await wait(400)
    const card = document.getElementById('card')!
    check(!card.hidden && /magnifier/.test(card.textContent ?? ''), 'Define shows the dictionary entry')
    await q.windowShot('55-define')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  } else check(false, 'found "telescope"')

  // Export, and the annotations come back when the book is opened again.
  const md = await debug.notes.markdown()
  check(!!md && md.text.includes('> Curiouser and curiouser') && md.text.includes('Alice grows'), 'Markdown export has the highlight and the note')
  const count = notes().list.length
  await debug.openBook(debug.path!)
  await debug.idle()
  check(notes().list.length === count && count > before, `annotations are kept (${count})`)

  // Contents links go to their chapter.
  const pl = await reveal(1, 'CHAPTERII.')
  if (pl) {
    pointer('pointerdown', pl)
    pointer('pointerup', pl)
    await wait(1500)
    await debug.idle()
    check(debug.sectionOfPage(debug.cur) === 3 || debug.sectionOfPage(debug.cur - 1) === 3, `a contents link goes to its chapter (now in section ${debug.sectionOfPage(debug.cur)})`)
  } else check(false, 'found the contents entry')

  // Footnotes open on a paper slip, in place (testbooks/footnotes.epub from scripts/make-footnote-epub.py).
  const alice = debug.path!
  const fnBook = alice.replace(/[^/]+$/, 'footnotes.epub')
  if (!(await debug.openBook(fnBook).then(() => debug.path === fnBook))) {
    log('SKIP footnotes: run scripts/make-footnote-epub.py')
  } else {
    await debug.idle()
    const card = document.getElementById('card')!
    for (const [needle, len, want] of [['note1', 1, 'The first note'], ['another[2]', 3, 'The second note']] as const) {
      const at = await text.find(0, needle)
      const p = at !== null && (await screenOf(0, at + needle.length - len, at + needle.length))
      if (!p) {
        check(false, `found the footnote reference ${needle}`)
        continue
      }
      pointer('pointerdown', p)
      pointer('pointerup', p)
      await wait(500)
      check(!card.hidden && card.textContent!.includes(want), `a footnote reference opens its note ("${card.textContent?.slice(0, 60)}")`)
      if (needle === 'note1') await q.windowShot('56-footnote')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await wait(100)
    }
  }
  await debug.openBook(alice)
  await debug.idle()
}

// ---------------------------------------------------------------- phase 6

/** Screen point of a placed book's spine (or cover, face out). */
function bookPoint(p: { pos: number[]; W: number; T: number; face: boolean }) {
  const v = { w: innerWidth, h: innerHeight }
  const camD = Math.max(v.w, v.h) * 2.2
  const z = p.face ? p.pos[2] + p.T / 2 : p.pos[2] + p.W / 2
  const w = 1 - z / camD
  return { x: v.w / 2 + (p.pos[0] - debug.shelf.pan - v.w / 2) / w, y: v.h / 2 + (p.pos[1] - v.h / 2) / w }
}
function shelfPointer(type: string, p: Vec) {
  debug.shelf.canvas.dispatchEvent(new PointerEvent(type, { clientX: p.x, clientY: p.y, pointerId: 11, pointerType: 'touch', isPrimary: true, bubbles: true }))
}
async function shelfIdle() {
  await wait(300)
  for (let t = 0; t < 100; t++) {
    const f = debug.shelf.frameCount
    await wait(120)
    if (debug.shelf.frameCount === f) break
  }
}

async function phase6() {
  const startBook = debug.path
  await debug.showShelf()
  await shelfIdle()
  await wait(1500) // spines are painted a few per frame
  await shelfIdle()
  const s = debug.shelf
  const lay = s.layout!
  log(`shelf: ${s.count} books, ${lay.rows} rows, case ${Math.round(lay.width)} px wide`)
  check(s.count >= 40, `the shelf shows the folder's books (${s.count})`)
  check(lay.books.some((b) => /\(Calibre\)/.test(b.book.title)), 'books from the Calibre library are on the shelf')
  const calibre = lay.books.find((b) => /\(Calibre\)/.test(b.book.title))
  check(!!calibre?.book.cover && calibre.book.author !== '', `Calibre's cover and author are used (${calibre?.book.author})`)
  const reading = lay.books.filter((b) => b.face)
  check(reading.length >= 1 && reading[0].book.path === startBook, 'the book being read stands face out on the top shelf')
  await q.windowShot('60-shelf')

  // Tap a spine: the book slides out and shows its cover and a card.
  const spine = lay.books.find((b) => !b.face && bookPoint(b).x > 300 && bookPoint(b).x < innerWidth - 300 && b.book.cover)!
  const pt = bookPoint(spine)
  shelfPointer('pointerdown', pt)
  shelfPointer('pointerup', pt)
  await shelfIdle()
  await wait(400)
  await shelfIdle()
  check(s.selected === spine.book.path, `tapping a spine pulls the book out (${spine.book.title})`)
  check(!s.card.hidden && s.card.textContent!.includes(spine.book.title), 'a card shows its title and progress')
  await q.windowShot('61-pulled-out')

  // Pan by dragging.
  const pan0 = s.pan
  shelfPointer('pointerdown', { x: innerWidth * 0.7, y: innerHeight * 0.5 })
  for (let i = 1; i <= 10; i++) {
    shelfPointer('pointermove', { x: innerWidth * 0.7 - i * 30, y: innerHeight * 0.5 })
    await frames(1)
  }
  await frames(6)
  shelfPointer('pointerup', { x: innerWidth * 0.4, y: innerHeight * 0.5 })
  await shelfIdle()
  check(s.pan > pan0 + 200, `dragging pans along the case (${Math.round(pan0)} -> ${Math.round(s.pan)})`)
  check(s.selected === null, 'panning puts the pulled-out book back')
  await q.windowShot('62-panned')

  // Read: the book opens and the shelf goes.
  const target = lay.books.find((b) => !b.face && bookPoint(b).x > 200 && bookPoint(b).x < innerWidth - 200)!
  const tp = bookPoint(target)
  shelfPointer('pointerdown', tp)
  shelfPointer('pointerup', tp)
  await shelfIdle()
  ;(s.card.querySelector('.read') as HTMLButtonElement).click()
  for (let t = 0; t < 100 && s.visible; t++) await wait(100)
  await debug.idle()
  check(!s.visible && debug.path === target.book.path, `Read opens the book (${target.book.title})`)
  await shot('63-opened-from-shelf')

  // A new file in the folder shows up by itself.
  await debug.showShelf()
  await shelfIdle()
  const n = s.count
  await q.testCopyBook(startBook!, 'new-arrival.epub')
  for (let t = 0; t < 50 && s.count === n; t++) await wait(100)
  check(s.count === n + 1, `a book added to the folder appears on the shelf (${n} -> ${s.count})`)
  await q.testRemoveBook('new-arrival.epub')
  for (let t = 0; t < 50 && s.count !== n; t++) await wait(100)
  check(s.count === n, 'and goes when it is removed')

  // Esc goes back to the book.
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await wait(200)
  check(!s.visible, 'Esc goes back to the book')
  q.memory('after the shelf')

  // Sound (muted, but measured before the master volume).
  const snd = debug.sound
  await debug.idle()
  await wait(400)
  const quiet = snd.level()
  let loud = 0
  debug.animatedTurn(1)
  for (let i = 0; i < 40; i++) {
    await frames(1)
    loud = Math.max(loud, snd.level())
  }
  await debug.idle()
  await wait(500)
  const after = snd.level()
  log(`sound: rest ${quiet.toFixed(4)}, turning ${loud.toFixed(4)}, after ${after.toFixed(4)}`)
  check(loud > 0.01 && loud > quiet * 5, 'a turning page rustles')
  check(after < 0.003, 'and the desk is quiet again after it lands')
  for (const amb of ['rain', 'fire', 'room'] as const) {
    snd.set({ ambience: amb })
    let lvl = 0
    for (let i = 0; i < 15; i++) {
      await wait(100)
      lvl = Math.max(lvl, snd.level())
    }
    log(`sound: ${amb} ${lvl.toFixed(4)}`)
    check(lvl > 0.005, `${amb} ambience plays`)
  }
  snd.set({ ambience: 'none' })
  await wait(1500)
  check(snd.level() < 0.003, `silence when the ambience is off (${snd.level().toFixed(4)})`)
}
