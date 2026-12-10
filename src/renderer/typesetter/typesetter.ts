// Runs in the offscreen typesetter window. Each book section is loaded into
// a sandboxed iframe and flowed into CSS columns exactly one page wide, so
// page k of a section is the iframe shifted left by k page widths.
import { makeBook } from '../../../vendor/foliate-js/view.js'
import type { Annotation } from '../../main/db'
import type { Typography } from '../../main/typesetter'
import { INK, strokePath } from '../book/inkpath'
import { cleanHTML, isNoteRef, noteBlock, rangeOf, rectsOf, textIndex, textOf, toOffset, wordAt } from './anchors'
import { hyphenator } from './hyphen'
import { forgetWidths, Justifier } from './justify'

type Section = { load(): Promise<string>; unload?(): void; linear?: string; resolveHref?(href: string): string }
type TocItem = { label?: string; href?: string; subitems?: TocItem[] | null }
type Book = {
  sections: Section[]
  metadata?: { title?: unknown; language?: string | string[] }
  toc?: TocItem[] | null
  resolveHref?(href: string): { index: number; anchor(doc: Document): Element | number | null } | null
  transformTarget?: EventTarget
}
type Geom = { width: number; height: number; dpr: number; spread: boolean; type: Typography }

const viewport = document.getElementById('viewport') as HTMLDivElement
const marker = document.getElementById('marker') as HTMLDivElement
const header = document.getElementById('header') as HTMLDivElement
const folio = document.getElementById('folio') as HTMLDivElement
const under = document.getElementById('under') as HTMLDivElement // highlights, under the text
const over = document.getElementById('over') as HTMLDivElement // ink, over it
let annotations: Annotation[] = [] // the reader's highlights and ink, drawn into the pages
let book: Book | null = null
let sections: Section[] = []
let bookTitle = ''
let chapterTitles: string[] = [] // running header of each section
let hyphenate: ((w: string) => string) | null = null
let geom: Geom = { width: 600, height: 900, dpr: 1, spread: true, type: { font: '', size: 1, leading: 1.45, margins: 1 } }
let starts: number[] = [] // global index of each measured section's first page
let total = 0 // pages in the measured sections
let run = 0 // bumped by every layout; stale work checks it and bails out
const urls = new Map<number, string>() // section documents, kept across layouts
const frames = new Map<number, HTMLIFrameElement>() // small LRU of laid-out sections
let shown: HTMLIFrameElement | null = null // never evicted while on display
const MAX_FRAMES = 4

/** Page margins in CSS px. Facing pages are mirrored: the inner margin (at
 *  the spine) is the wider one, as in a printed book. */
const margins = () => ({
  inner: Math.round(geom.width * 0.1 * geom.type.margins),
  outer: Math.round(geom.width * 0.075 * geom.type.margins),
  top: Math.round(geom.height * 0.085),
  bottom: Math.round(geom.height * 0.085),
})
const baseSize = () => Math.max(14, Math.min(24, Math.round(geom.height / 48))) * geom.type.size

const setImportant = (el: HTMLElement, styles: Record<string, string>) => {
  for (const [k, v] of Object.entries(styles)) el.style.setProperty(k, v, 'important')
}

const titleOf = (t: unknown): string =>
  typeof t === 'string' ? t : t && typeof t === 'object' ? String(Object.values(t)[0] ?? '') : ''

function dropFrames() {
  for (const f of frames.values()) f.remove()
  frames.clear()
  shown = null
}

async function open(data: Uint8Array, name: string) {
  run++
  dropFrames()
  forgetWidths()
  lastCounts = []
  for (const i of urls.keys()) sections[i]?.unload?.()
  urls.clear()
  book = (await makeBook(new File([data as BlobPart], name))) as Book
  // Same CSS fixups as foliate-js's paginator: viewport units would refer to
  // this window, and page breaks must become column breaks.
  book.transformTarget?.addEventListener('data', (e) => {
    const detail = (e as CustomEvent).detail
    if (detail.type !== 'text/css') return
    detail.data = Promise.resolve(detail.data).then((css: string) =>
      css
        .replace(/(?<=[{\s;])-epub-/gi, '')
        .replace(/(\d*\.?\d+)vw/gi, (_, d) => (parseFloat(d) * geom.width) / 100 + 'px')
        .replace(/(\d*\.?\d+)vh/gi, (_, d) => (parseFloat(d) * geom.height) / 100 + 'px')
        .replace(/page-break-(after|before|inside)\s*:/gi, (_, x) => `-webkit-column-break-${x}:`)
        .replace(/break-(after|before|inside)\s*:\s*(avoid-)?page/gi, (_, x, y) => `break-${x}: ${y ?? ''}column`),
    )
  })
  sections = book.sections.filter((s) => s.linear !== 'no')
  bookTitle = titleOf(book.metadata?.title) || name
  chapterTitles = runningTitles(book)
  const lang = book.metadata?.language
  hyphenate = await hyphenator((Array.isArray(lang) ? lang[0] : lang) ?? 'en')
  return { title: bookTitle }
}

/** Each section's running header: the table of contents entry it starts, or
 *  the one before it. */
function runningTitles(b: Book): string[] {
  const bySpine = new Map<number, string>()
  const walk = (items?: TocItem[] | null) => {
    for (const it of items ?? []) {
      const i = it.href ? b.resolveHref?.(it.href)?.index : undefined
      const label = it.label?.replace(/\s+/g, ' ').trim()
      if (i !== undefined && i >= 0 && label && !bySpine.has(i)) bySpine.set(i, label)
      walk(it.subitems)
    }
  }
  walk(b.toc)
  let last = ''
  return sections.map((sec) => (last = bySpine.get(b.sections.indexOf(sec)) ?? last))
}

function styleDocument(doc: Document) {
  const { width, height, type } = geom
  const m = margins()
  const font = type.font ? `"${type.font}", ` : ''
  const base = doc.createElement('style')
  // Prepended so the book's own CSS still wins where it says something.
  base.textContent = `
    html { font-size: ${baseSize()}px; color: #1a1612; line-height: ${type.leading};
           font-family: ${font}Alegreya, Lora, "Noto Serif", serif; }
    body { text-align: justify; }
    a:link, a:visited { color: inherit; text-decoration: none; }
    .quire-opening::first-letter { initial-letter: 3; margin-right: 0.06em; color: #6b2a1d;
                                   font-style: normal; font-weight: normal; }
    .quire-ornament { text-align: center; text-indent: 0; color: #7a6450; margin: 0.3em 0 0.9em;
                      font: 1.6em/1 "DejaVu Serif", serif; break-after: avoid; }`
  doc.head.prepend(base)
  // The reader's choices beat the book's: font, leading, page control.
  const mine = doc.createElement('style')
  mine.textContent = `
    p { orphans: 2 !important; widows: 2 !important; }
    h1, h2, h3, h4, h5, h6 { break-after: avoid !important; }
    ${type.font ? `body :not(code, pre, kbd, samp, tt, code *, pre *) { font-family: "${type.font}", serif !important; }` : ''}
    body :not(h1, h2, h3, h4, h5, h6, h1 *, h2 *, h3 *, h4 *, h5 *, h6 *) { line-height: ${type.leading} !important; }`
  doc.head.append(mine)
  // Columns repeat every page width; the outer margin is the padding and the
  // gap holds both margins. show() slides recto pages over by the difference.
  setImportant(doc.documentElement, {
    'box-sizing': 'border-box',
    'column-width': `${width - m.inner - m.outer}px`,
    'column-gap': `${m.inner + m.outer}px`,
    'column-fill': 'auto',
    height: `${height}px`,
    // right padding = inner, so one column fills the box and the next starts a page width on
    padding: `${m.top}px ${m.inner}px ${m.bottom}px ${m.outer}px`,
    overflow: 'hidden',
    'overflow-wrap': 'break-word',
    position: 'static', border: '0', margin: '0', background: 'transparent',
    'max-height': 'none', 'max-width': 'none', 'min-height': 'none', 'min-width': 'none',
  })
  setImportant(doc.body, { 'max-height': 'none', 'max-width': 'none', margin: '0', background: 'transparent' })
  for (const el of doc.body.querySelectorAll<HTMLElement>('img, svg, video')) {
    setImportant(el, {
      'max-height': `${height - m.top - m.bottom}px`,
      'max-width': '100%',
      'object-fit': 'contain',
      'break-inside': 'avoid',
      'box-sizing': 'border-box',
    })
  }
}

/** A chapter opens with a heading and a paragraph of text: sink the heading a
 *  little, set an ornament under it and a drop cap in the paragraph. Returns
 *  the paragraph and its drop cap's width, or null if this is no chapter start. */
function dressChapterStart(doc: Document): { p: HTMLElement; letter: Text; capWidth: number } | null {
  const heading = doc.body.querySelector<HTMLElement>('h1, h2, h3')
  if (!heading) return null
  const before = doc.createRange()
  before.setStart(doc.body, 0)
  before.setEndBefore(heading)
  if (before.toString().trim().length > 200) return null // a heading in mid-section
  const p = [...doc.body.querySelectorAll<HTMLElement>('p')].find(
    (x) => heading.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING && x.textContent!.trim(),
  )
  if (!p || p.textContent!.trim().length < 150) return null
  const walker = doc.createTreeWalker(p, NodeFilter.SHOW_TEXT)
  let t = walker.nextNode() as Text | null
  while (t && !t.data.trim()) t = walker.nextNode() as Text | null
  if (!t || t.parentElement !== p) return null // starts inside markup (a link, an image)
  const m = /^(\s*)([“"‘'(\[«]*\p{L})/u.exec(t.data)
  if (!m) return null
  // Chromium draws initial-letter only on ::first-letter (which also takes
  // the opening quote). The letter gets a text node of its own, so line
  // breaking can leave it out.
  const letter = t
  const rest = t.splitText(m[0].length)
  p.classList.add('quire-opening')
  p.style.setProperty('text-indent', '0', 'important')
  const orn = doc.createElement('div')
  orn.className = 'quire-ornament'
  orn.textContent = '❦'
  heading.after(orn)
  heading.style.setProperty('padding-top', `${Math.round(geom.height * 0.08)}px`, 'important')
  // the lines beside the cap start where the text after it starts
  const after = doc.createRange()
  after.setStart(rest, 0)
  after.setEnd(rest, Math.min(1, rest.length))
  const box = p.getBoundingClientRect()
  const capWidth = after.getBoundingClientRect().left - box.left - parseFloat(getComputedStyle(p).paddingLeft)
  return { p, letter, capWidth }
}

/** Knuth–Plass for every justified paragraph (see justify.ts). */
function typeset(doc: Document) {
  const opening = dressChapterStart(doc)
  const j = new Justifier(doc, hyphenate)
  const plans = [...doc.body.querySelectorAll<HTMLElement>('p')].map((p) =>
    opening?.p === p ? j.plan(p, { lines: 3, by: opening.capWidth }, opening.letter) : j.plan(p),
  )
  for (const apply of plans) apply?.()
  return !!opening
}

const loading = new Map<number, Promise<HTMLIFrameElement>>()

/** Section i laid out in its iframe. Background measuring and the reader's
 *  queries can ask for the same section at once: they share one load. */
function loadSection(i: number): Promise<HTMLIFrameElement> {
  const cached = frames.get(i)
  if (cached) {
    frames.delete(i)
    frames.set(i, cached) // mark most recently used
    return Promise.resolve(cached)
  }
  let p = loading.get(i)
  if (!p) {
    p = layOut(i).finally(() => loading.delete(i))
    loading.set(i, p)
  }
  return p
}

// The bundled typefaces (public/fonts, also in fonts.css for this window and
// the reader's). A section's document is a separate page, so it gets the faces
// it uses added directly: the chosen font, and Alegreya for everything else.
const FACES: Record<string, [file: string, style: string, weight: string][]> = {
  Alegreya: [['Alegreya.ttf', 'normal', '400 900'], ['Alegreya-Italic.ttf', 'italic', '400 900']],
  Lora: [['Lora.ttf', 'normal', '400 700'], ['Lora-Italic.ttf', 'italic', '400 700']],
  'Libre Baskerville': [['LibreBaskerville.ttf', 'normal', '400 700'], ['LibreBaskerville-Italic.ttf', 'italic', '400 700']],
  'Source Serif 4': [['SourceSerif4.ttf', 'normal', '200 900'], ['SourceSerif4-Italic.ttf', 'italic', '200 900']],
  'Noto Serif': [
    ['NotoSerif-Regular.ttf', 'normal', '400'],
    ['NotoSerif-Italic.ttf', 'italic', '400'],
    ['NotoSerif-Bold.ttf', 'normal', '700'],
    ['NotoSerif-BoldItalic.ttf', 'italic', '700'],
  ],
}
const fontFiles = new Map<string, Promise<Uint8Array>>()

async function installFonts(doc: Document, win: Window, families: string[]) {
  const Face = (win as unknown as typeof globalThis).FontFace
  await Promise.all(
    families.flatMap((family) =>
      (FACES[family] ?? []).map(async ([file, style, weight]) => {
        let data = fontFiles.get(file)
        if (!data) fontFiles.set(file, (data = window.typesetterHost.font(file)))
        const face = new Face(family, (await data) as Uint8Array<ArrayBuffer>, { style, weight })
        doc.fonts.add(face)
        await face.load()
      }),
    ),
  )
}

async function layOut(i: number): Promise<HTMLIFrameElement> {
  const myRun = run
  let src = urls.get(i)
  if (!src) {
    src = await sections[i].load()
    urls.set(i, src)
  }
  const f = document.createElement('iframe')
  f.setAttribute('sandbox', 'allow-same-origin') // no book scripts
  f.setAttribute('scrolling', 'no')
  f.style.width = `${geom.width}px`
  f.style.height = `${geom.height}px`
  viewport.append(f)
  await new Promise((r) => {
    f.addEventListener('load', r, { once: true })
    f.src = src
  })
  const doc = f.contentDocument!
  styleDocument(doc)
  await installFonts(doc, f.contentWindow!, [...new Set([geom.type.font || 'Alegreya', 'Alegreya'])])
  await Promise.all(
    [...doc.images].map((img) => (img.complete ? null : new Promise((r) => (img.onload = img.onerror = r)))),
  )
  await doc.fonts.ready
  const t0 = performance.now()
  const opener = typeset(doc)
  if (myRun === run) console.log(`section ${i}: typeset in ${(performance.now() - t0).toFixed(0)} ms`)
  if (myRun !== run) {
    f.remove() // laid out for a geometry that is gone
    throw new Error('superseded')
  }
  // Content ends at the right edge of the last column; columns repeat every page width.
  const range = doc.createRange()
  range.selectNodeContents(doc.body)
  const end = range.getBoundingClientRect().right - doc.documentElement.getBoundingClientRect().left
  const pages = Math.max(1, Math.ceil((end - 1) / geom.width))
  f.style.width = `${pages * geom.width}px`
  f.dataset.pages = String(pages)
  f.dataset.opener = opener ? '1' : ''
  // title pages, covers, colophons: no running header or page number
  f.dataset.plain = doc.body.textContent!.trim().length < 600 ? '1' : ''
  frames.set(i, f)
  for (const [old, of] of frames) {
    if (frames.size <= MAX_FRAMES) break
    if (of === shown) continue
    of.remove()
    frames.delete(old)
  }
  return f
}

const snapshot = () => ({ run, pageCount: total, sectionStarts: [...starts], complete: !guessing && starts.length === sections.length })

let counts: number[] = [] // pages of the sections measured so far, in order
let lastCounts: number[] = [] // of the last complete layout of this book: the basis for guesses
let guessing = false // starts/total are partly guessed (see layout)

const pagesOf = async (i: number) => Number((await loadSection(i)).dataset.pages)

function setStarts(c: number[]) {
  starts = []
  total = 0
  for (const n of c) {
    starts.push(total)
    total += n
  }
}

async function measureNext() {
  counts.push(await pagesOf(counts.length))
  if (!guessing) setStarts(counts)
}

/** Measure sections in order up to 'need', answer, then finish in the
 *  background. When the book was laid out before (a new size or typography),
 *  only the reading section ('need' - 1) is measured first and the other
 *  sections' page counts are guessed from the last layout, so the reader sees
 *  the change at once; the exact counts follow through progress(). */
async function layout(g: Geom, need: number) {
  run++
  geom = g
  dropFrames()
  Object.assign(viewport.style, {
    width: `${g.width}px`,
    height: `${g.height}px`,
    transform: `scale(${g.dpr})`,
  })
  counts = []
  const myRun = run
  const reading = Math.min(Math.max(0, need - 1), sections.length - 1)
  guessing = lastCounts.length === sections.length && reading > 0
  if (guessing) {
    const n = await pagesOf(reading)
    const scale = n / lastCounts[reading]
    setStarts(lastCounts.map((c, i) => (i === reading ? n : Math.max(1, Math.round(c * scale)))))
  } else {
    while (counts.length <= Math.min(need, sections.length - 1)) await measureNext()
  }
  setTimeout(async () => {
    try {
      while (myRun === run && counts.length < sections.length) {
        await measureNext()
        if (myRun !== run) break
        if (guessing && counts.length > reading) {
          // the sections before the reading position are measured: from here on exact
          guessing = false
          setStarts(counts)
        }
        if (!guessing) window.typesetterHost.progress(snapshot())
      }
      if (myRun === run) lastCounts = [...counts]
    } catch {
      // superseded by a newer layout
    }
  })
  return snapshot()
}

/** Self-test: how well section i is set. Every line that ends at a break
 *  Knuth–Plass chose must end at the column's right edge. */
async function check(i: number) {
  const doc = (await loadSection(i)).contentDocument!
  const set = [...doc.querySelectorAll<HTMLElement>('p')].filter((p) => p.style.whiteSpace === 'nowrap')
  let lines = 0
  let hyphens = 0
  let worst = 0
  let sum = 0
  for (const p of set) {
    const cols = [...p.getClientRects()]
    const pad = parseFloat(getComputedStyle(p).paddingRight)
    for (const br of p.querySelectorAll('br')) {
      const w = doc.createTreeWalker(p, NodeFilter.SHOW_TEXT)
      w.currentNode = br
      let t = w.previousNode() as Text | null
      while (t && !t.data.trim()) t = w.previousNode() as Text | null
      if (!t) continue
      const end = t.data.trimEnd().length
      if (t.data === '-') hyphens++
      const r = doc.createRange()
      r.setStart(t, end - 1)
      r.setEnd(t, end)
      const rect = r.getBoundingClientRect()
      const col = cols.find((c) => rect.left >= c.left - 1 && rect.right <= c.right + 40 && rect.top >= c.top - 1 && rect.bottom <= c.bottom + 1)
      if (!col) continue
      lines++
      const d = Math.abs(col.right - pad - rect.right)
      worst = Math.max(worst, d)
      sum += d
    }
  }
  return { paragraphs: doc.querySelectorAll('p').length, set: set.length, lines, hyphens, worst, mean: sum / Math.max(1, lines), opener: !!doc.querySelector('.quire-opening'),
    // the section uses the bundled face, not whatever the system has
    bundled: [...doc.fonts].some((f) => f.family.replace(/"/g, '') === 'Alegreya' && f.status === 'loaded') }
}

/** Running header and page number, drawn over the page in the typesetter window. */
function dressPage(index: number, s: number, k: number, recto: boolean, f: HTMLIFrameElement) {
  const m = margins()
  const left = recto ? m.inner : m.outer
  const right = recto ? m.outer : m.inner
  const size = baseSize()
  const font = geom.type.font ? `"${geom.type.font}", ` : ''
  const plain = f.dataset.plain === '1'
  const opening = k === 0 && f.dataset.opener === '1'
  for (const el of [header, folio]) {
    Object.assign(el.style, { left: `${left}px`, right: `${right}px`, fontFamily: `${font}Alegreya, Lora, serif` })
  }
  header.hidden = plain || opening
  header.textContent = recto ? chapterTitles[s] || bookTitle : bookTitle
  Object.assign(header.style, { top: `${Math.round(m.top * 0.42)}px`, fontSize: `${size * 0.78}px` })
  folio.hidden = plain
  folio.textContent = String(index + 1)
  // the folio sits in the outer corner on the header line; a chapter's first
  // page has no header and carries its folio centred at the foot
  Object.assign(folio.style, {
    top: opening ? `${geom.height - Math.round(m.bottom * 0.6)}px` : `${Math.round(m.top * 0.42)}px`,
    fontSize: `${size * 0.82}px`,
    textAlign: opening ? 'center' : recto ? 'right' : 'left',
  })
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

const sectionOf = (index: number) => {
  let s = starts.length - 1
  while (s > 0 && starts[s] > index) s--
  return s
}

/** Where page 'index' lies in its section's document: page x = doc x - k·width + shift. */
function placeOf(index: number) {
  const s = sectionOf(index)
  const k = index - starts[s]
  // spreads: even pages are rectos (the cover alone on the right); single pages are all rectos
  const recto = !geom.spread || index % 2 === 0
  const m = margins()
  const shift = recto ? m.inner - m.outer : 0
  return { s, k, recto, shift, left: recto ? m.inner : m.outer, colW: geom.width - m.inner - m.outer }
}
const toPage = (pl: ReturnType<typeof placeOf>, x: number) => x - pl.k * geom.width + pl.shift
const toDoc = (pl: ReturnType<typeof placeOf>, x: number) => x + pl.k * geom.width - pl.shift

/** Puts page 'index' on display in this window (for a capture or a hit test). */
async function present(index: number) {
  const pl = placeOf(index)
  const f = await loadSection(pl.s)
  shown = f
  for (const other of frames.values()) other.style.visibility = other === f ? 'visible' : 'hidden'
  f.style.transform = `translateX(${-pl.k * geom.width + pl.shift}px)`
  dressPage(index, pl.s, pl.k, pl.recto, f)
  drawMarks(f.contentDocument!, pl)
  return { doc: f.contentDocument!, pl }
}

async function show(index: number, mark: number) {
  await present(index)
  marker.style.top = `${Math.round(geom.height * geom.dpr)}px`
  marker.style.background = `rgb(${mark}, ${255 - mark}, 85)`
  await nextFrame()
}

// ---------------------------------------------------------------- annotations

const HIGHLIGHT: Record<string, string> = { yellow: '#f6dc5c', green: '#a6d99a', pink: '#f2a2bd', blue: '#97c3ee' }

/** Rects of [start, end) on page pl, in page coordinates. */
function pageRects(doc: Document, pl: ReturnType<typeof placeOf>, start: number, end: number) {
  return rectsOf(doc, start, end)
    .map((r) => ({ x: toPage(pl, r.left), y: r.top, w: r.width, h: r.height }))
    .filter((r) => r.x + r.w / 2 >= 0 && r.x + r.w / 2 <= geom.width)
}

/** Where an ink stroke's points count from, in page coordinates, or null if
 *  its anchor is not on this page. */
function inkOrigin(doc: Document, pl: ReturnType<typeof placeOf>, a: Annotation): [number, number] | null {
  const r = rangeOf(doc, a.start, a.start + 1)?.getBoundingClientRect()
  if (!r) return null
  const x = toPage(pl, r.left)
  if (x < -1 || x > geom.width) return null
  if (a.ink!.side === 'text') return [x, r.top]
  return [a.ink!.side === 'left' ? pl.left : pl.left + pl.colW, r.top]
}

function drawMarks(doc: Document, pl: ReturnType<typeof placeOf>) {
  under.replaceChildren()
  over.replaceChildren()
  const here = annotations.filter((a) => a.section === pl.s)
  if (!here.length) return
  for (const a of here) {
    if (a.kind !== 'highlight') continue
    for (const r of pageRects(doc, pl, a.start, a.end)) {
      const d = document.createElement('div')
      d.className = 'hl'
      // a marker stroke reaches a little past the letters
      Object.assign(d.style, { left: `${r.x - 1.5}px`, top: `${r.y + r.h * 0.08}px`, width: `${r.w + 3}px`, height: `${r.h * 0.88}px`, background: HIGHLIGHT[a.color] ?? HIGHLIGHT.yellow })
      under.append(d)
    }
  }
  const paths = here
    .filter((a) => a.kind === 'ink' && a.ink)
    .map((a) => {
      const o = inkOrigin(doc, pl, a)
      return o ? `<path d="${strokePath(a.ink!.pts, o[0], o[1])}"/>` : ''
    })
    .join('')
  if (paths) over.insertAdjacentHTML('beforeend', `<svg width="${geom.width}" height="${geom.height}" fill="${INK}" fill-opacity="0.93">${paths}</svg>`)
}

/** The text under a point of page 'index': its section and offset, whether
 *  the point is really on a line of text, and the link there, if any. */
async function hit(index: number, x: number, y: number) {
  const { doc, pl } = await present(index)
  const dx = toDoc(pl, x)
  const caret = doc.caretPositionFromPoint(dx, y)
  if (!caret) return null
  // a caret lies between characters: take the character whose box holds the point
  const near = toOffset(doc, caret.offsetNode, caret.offset)
  const box = (o: number) => (o >= 0 ? rangeOf(doc, o, o + 1)?.getBoundingClientRect() : undefined)
  const inside = (c: DOMRect | undefined) => !!c && dx >= c.left && dx <= c.right && y >= c.top - 2 && y <= c.bottom + 2
  const offset = [near, near - 1, near + 1].find((o) => inside(box(o))) ?? near
  const c = box(offset)
  const onText = !!c && y >= c.top - 2 && y <= c.bottom + 2 && dx >= c.left - c.height && dx <= c.right + c.height
  const a = doc.elementFromPoint(dx, y)?.closest('a[href]')
  return { section: pl.s, offset, onText, link: a ? a.getAttribute('href') : null }
}

async function word(index: number, x: number, y: number) {
  const h = await hit(index, x, y)
  if (!h?.onText) return null
  const doc = frames.get(h.section)!.contentDocument!
  // (beside a drop cap the point may land on the opening quote)
  const w = wordAt(doc, h.offset) ?? wordAt(doc, h.offset + 1)
  return w ? { section: h.section, start: w[0], end: w[1], text: textOf(doc, w[0], w[1]) } : null
}

/** Rects of [start, end) of a section on each of the given pages. */
async function rects(section: number, start: number, end: number, pages: number[]) {
  const doc = (await loadSection(section)).contentDocument!
  return pages
    .filter((p) => p >= 0 && p < total && sectionOf(p) === section)
    .map((p) => ({ index: p, rects: pageRects(doc, placeOf(p), start, end) }))
}

async function text(section: number, start: number, end: number) {
  return textOf((await loadSection(section)).contentDocument!, start, end)
}

/** A pen line under some text: the words above it, or null if it isn't under a line. */
async function underline(index: number, x0: number, x1: number, y: number) {
  const { doc, pl } = await present(index)
  for (let up = 1; up < 30; up += 2) {
    const caret = doc.caretPositionFromPoint(toDoc(pl, (x0 + x1) / 2), y - up)
    if (!caret) continue
    const off = toOffset(doc, caret.offsetNode, caret.offset)
    const c = rangeOf(doc, off, off + 1)?.getBoundingClientRect()
    if (!c || c.bottom < y - c.height * 0.8 || c.top > y - up + 1) continue
    // the line above the stroke: the words its ends reach
    const lineY = (c.top + c.bottom) / 2
    const at = (x: number) => {
      const p = doc.caretPositionFromPoint(toDoc(pl, Math.min(pl.left + pl.colW - 1, Math.max(pl.left + 1, x))), lineY)
      return p ? toOffset(doc, p.offsetNode, p.offset) : off
    }
    const a = at(x0)
    const b = at(x1)
    const start = wordAt(doc, a)?.[0] ?? a
    const end = wordAt(doc, Math.max(a, b - 1))?.[1] ?? b
    if (end <= start) return null
    return { section: pl.s, start, end, text: textOf(doc, start, end) }
  }
  return null
}

/** Anchors a pen stroke (points x y pressure in page coordinates): to the
 *  character it starts on if it is over the text, else to the line beside it
 *  and the text column's edge, so margin notes stay in the margin. */
async function anchorInk(index: number, pts: number[]) {
  const { doc, pl } = await present(index)
  let x0 = Infinity
  let x1 = -Infinity
  let y0 = Infinity
  let y1 = -Infinity
  for (let i = 0; i < pts.length; i += 3) {
    x0 = Math.min(x0, pts[i])
    x1 = Math.max(x1, pts[i])
    y0 = Math.min(y0, pts[i + 1])
    y1 = Math.max(y1, pts[i + 1])
  }
  const cx = (x0 + x1) / 2
  const side = cx < pl.left ? 'left' : cx > pl.left + pl.colW ? 'right' : 'text'
  const px = side === 'text' ? pts[0] : side === 'left' ? pl.left + 2 : pl.left + pl.colW - 2
  const py = side === 'text' ? pts[1] : (y0 + y1) / 2
  const caret = doc.caretPositionFromPoint(toDoc(pl, Math.min(pl.left + pl.colW - 1, Math.max(pl.left + 1, px))), Math.min(geom.height - 1, Math.max(0, py)))
  if (!caret) return null
  const start = toOffset(doc, caret.offsetNode, caret.offset)
  const a = { section: pl.s, start, end: start, ink: { side, pts: [] as number[] } } as Pick<Annotation, 'section' | 'start' | 'end'> & { ink: NonNullable<Annotation['ink']> }
  const o = inkOrigin(doc, pl, { ...a, kind: 'ink' } as Annotation)
  if (!o) return null
  a.ink.pts = pts.map((v, i) => (i % 3 === 0 ? v - o[0] : i % 3 === 1 ? v - o[1] : v))
  return a
}

/** Ids of the marks an eraser path (x y pairs, page coordinates) touches on page 'index'. */
async function erase(index: number, path: number[]) {
  const { doc, pl } = await present(index)
  const R = 9
  const near = (x: number, y: number) => {
    for (let i = 0; i < path.length; i += 2) if (Math.hypot(path[i] - x, path[i + 1] - y) < R) return true
    return false
  }
  const ids: string[] = []
  for (const a of annotations) {
    if (a.section !== pl.s) continue
    if (a.kind === 'ink' && a.ink) {
      const o = inkOrigin(doc, pl, a)
      if (!o) continue
      for (let i = 0; i < a.ink.pts.length; i += 3)
        if (near(a.ink.pts[i] + o[0], a.ink.pts[i + 1] + o[1])) {
          ids.push(a.id)
          break
        }
    } else if (a.kind === 'highlight') {
      const hitRect = pageRects(doc, pl, a.start, a.end).some((r) => {
        for (let i = 0; i < path.length; i += 2) if (path[i] >= r.x && path[i] <= r.x + r.w && path[i + 1] >= r.y && path[i + 1] <= r.y + r.h) return true
        return false
      })
      if (hitRect) ids.push(a.id)
    }
  }
  return ids
}

/** Where a link in section s leads: a footnote to show in place, or a place to go. */
async function follow(s: number, href: string) {
  if (/^[a-z][\w+.-]*:/i.test(href) && !href.startsWith('blob:')) return { kind: 'external' as const, href }
  const path = sections[s].resolveHref?.(href) ?? href
  const r = book?.resolveHref?.(path)
  if (!r || r.index < 0) return null
  const target = book!.sections[r.index]
  const j = sections.indexOf(target)
  let doc: Document
  if (j >= 0) doc = (await loadSection(j)).contentDocument!
  else {
    // not in the reading order (endnotes kept aside): read it without laying it out
    const src = await fetch(await target.load()).then((res) => res.text())
    const parsed = new DOMParser().parseFromString(src, 'application/xhtml+xml')
    doc = parsed.querySelector('parsererror') ? new DOMParser().parseFromString(src, 'text/html') : parsed
  }
  const found = r.anchor(doc)
  // (an iframe's elements are not 'instanceof Element' of this window)
  const el = found && typeof found === 'object' && found.nodeType === Node.ELEMENT_NODE ? found : null
  const from = frames.get(s)?.contentDocument
  const link = from ? [...from.querySelectorAll('a[href]')].find((a) => a.getAttribute('href') === href) : undefined
  if (el && (j < 0 || (link && isNoteRef(link, el)))) {
    const block = noteBlock(el)
    const back = link?.id ? `#${link.id}` : ''
    return { kind: 'note' as const, label: link?.textContent?.trim() ?? '', html: cleanHTML(block, back) }
  }
  if (j < 0) return null
  // as a location (section + fraction): page numbers past the measured sections aren't known yet
  const x = el ? el.getBoundingClientRect().left : 0
  const pages = Number(frames.get(j)?.dataset.pages ?? 1)
  return { kind: 'jump' as const, loc: j + Math.min(pages - 1, Math.max(0, Math.floor(x / geom.width))) / pages }
}

/** Highlights with a typed note on the given pages, for the paper slips. */
async function slips(pages: number[]) {
  const out: { id: string; index: number; y: number }[] = []
  for (const p of pages) {
    if (p < 0 || p >= total) continue
    const pl = placeOf(p)
    const notes = annotations.filter((a) => a.section === pl.s && a.kind === 'highlight' && a.note)
    if (!notes.length) continue
    const doc = (await loadSection(pl.s)).contentDocument!
    for (const a of notes) {
      const r = pageRects(doc, pl, a.start, a.end)[0]
      if (r) out.push({ id: a.id, index: p, y: r.y + r.h / 2 })
    }
  }
  return out
}

/** Self-test: the page offset of a section's character, e.g. to find a word. */
async function find(section: number, needle: string) {
  const doc = (await loadSection(section)).contentDocument!
  const all = textIndex(doc).nodes.map((n) => n.data).join('').replace(/\s+/g, '')
  const i = all.indexOf(needle.replace(/\s+/g, ''))
  return i < 0 ? null : i
}

declare global {
  interface Window {
    typesetterHost: {
      onCall(h: (method: string, args: unknown[]) => Promise<unknown>): void
      progress(layout: ReturnType<typeof snapshot>): void
      pattern(file: string): Promise<Uint8Array>
      font(file: string): Promise<Uint8Array>
    }
  }
}

window.typesetterHost.onCall(async (method, args) => {
  switch (method) {
    case 'open': return open(args[0] as Uint8Array, args[1] as string)
    case 'layout': return layout(args[0] as Geom, args[1] as number)
    case 'check': return check(args[0] as number)
    case 'cancel': return void run++ // a newer layout is coming: stop measuring for this one
    case 'show': return show(args[0] as number, args[1] as number)
    case 'annotate':
      annotations = args[0] as Annotation[]
      return null
    case 'hit': return hit(args[0] as number, args[1] as number, args[2] as number)
    case 'word': return word(args[0] as number, args[1] as number, args[2] as number)
    case 'rects': return rects(args[0] as number, args[1] as number, args[2] as number, args[3] as number[])
    case 'text': return text(args[0] as number, args[1] as number, args[2] as number)
    case 'underline': return underline(args[0] as number, args[1] as number, args[2] as number, args[3] as number)
    case 'anchorInk': return anchorInk(args[0] as number, args[1] as number[])
    case 'erase': return erase(args[0] as number, args[1] as number[])
    case 'follow': return follow(args[0] as number, args[1] as string)
    case 'slips': return slips(args[0] as number[])
    case 'titles': return { book: bookTitle, chapters: chapterTitles }
    case 'find': return find(args[0] as number, args[1] as string)
  }
  throw new Error(`unknown typesetter method ${method}`)
})
