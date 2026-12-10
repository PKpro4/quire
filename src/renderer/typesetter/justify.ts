// Applies Knuth–Plass line breaking to the paragraphs of a laid-out section.
// Words are measured with a canvas in the section's own document (so the
// book's embedded fonts are used), the paragraph is broken as a whole, and
// the result is fixed in the DOM: a <br> at every chosen break (plus a hyphen
// where a word is split), word-spacing per line to fill it exactly, and
// 'white-space: nowrap' so the browser cannot break anywhere else.
import { breakLines, INF, type Item } from './knuth'

type Hyphenate = ((word: string) => string) | null

const SPACE = /[ \t\n\r\f]+/y
const WORD = /[^ \t\n\r\f]+/y
const SHY = '\u00AD'
const BREAKS_INSIDE = /[\u00AD\-–—]/
const HYPHEN_PENALTY = 50
const DASH_PENALTY = 50
const STRETCH = 1 / 2 // of the space's width, as in TeX
const SHRINK = 1 / 3

// where an item lives in the DOM, to apply a break there
type Ref =
  | { kind: 'space'; node: Text; offset: number; length: number }
  | { kind: 'hyphen'; node: Text; offset: number } // split the word and add a hyphen
  | { kind: 'split'; node: Text; offset: number } // split after an explicit dash
  | { kind: 'br' }
  | null

type Font = { font: string; spacing: number; upper: boolean; space: number }

class Paragraph {
  items: Item[] = []
  refs: Ref[] = []
  private afterBreak = true // whitespace at a line start collapses

  push(item: Item, ref: Ref) {
    this.items.push(item)
    this.refs.push(ref)
  }
  /** End a line here for good (a <br>, or the paragraph's end). */
  force(ref: Ref) {
    while (this.items.length && this.items[this.items.length - 1].type === 'glue') {
      this.items.pop()
      this.refs.pop()
    }
    this.push({ type: 'penalty', width: 0, penalty: INF, flagged: false }, null)
    this.push({ type: 'glue', width: 0, stretch: 1e6, shrink: 0 }, null)
    this.push({ type: 'penalty', width: 0, penalty: -INF, flagged: false }, ref)
    this.afterBreak = true
  }
  space(width: number, ref: Ref) {
    const last = this.items[this.items.length - 1]
    if (this.afterBreak || last?.type === 'glue') return
    this.push({ type: 'glue', width, stretch: width * STRETCH, shrink: width * SHRINK }, ref)
  }
  box(width: number) {
    this.push({ type: 'box', width }, null)
    this.afterBreak = false
  }
}

// Word widths by font, shared by all sections of a book (cleared on opening another).
const widths = new Map<string, Map<string, number>>()
export const forgetWidths = () => widths.clear()

export class Justifier {
  private ctx: CanvasRenderingContext2D
  private current = '' // the canvas's font
  private fonts = new Map<Element, Font>()
  private dropCap: Text | null = null // beside the lines, not in them
  private hyphens = false // in this pass

  constructor(private doc: Document, private hyphenate: Hyphenate) {
    // a canvas of the section's document resolves the book's @font-face fonts
    this.ctx = doc.createElement('canvas').getContext('2d')!
  }

  private fontOf(el: Element): Font {
    let f = this.fonts.get(el)
    if (!f) {
      const s = getComputedStyle(el)
      const font = `${s.fontStyle} ${s.fontVariantCaps === 'small-caps' ? 'small-caps ' : ''}${s.fontWeight} ${s.fontSize} ${s.fontFamily}`
      f = { font, spacing: parseFloat(s.letterSpacing) || 0, upper: s.textTransform === 'uppercase', space: 0 }
      f.space = this.measure(f, ' ') + (parseFloat(s.wordSpacing) || 0)
      this.fonts.set(el, f)
    }
    return f
  }

  private measure(f: Font, text: string) {
    let cache = widths.get(f.font)
    if (!cache) widths.set(f.font, (cache = new Map()))
    let w = cache.get(text)
    if (w === undefined) {
      // assigning ctx.font parses the font string: only when it changes
      if (this.current !== f.font) this.ctx.font = this.current = f.font
      w = this.ctx.measureText(f.upper ? text.toUpperCase() : text).width + f.spacing * text.length
      cache.set(text, w)
    }
    return w
  }

  /** Break paragraph p, without touching the DOM yet: returns the change to
   *  make, or null to leave the paragraph to the browser. Plan every paragraph
   *  first and apply after, so the section is laid out only once.
   *  'narrow' shortens the first lines, beside the drop cap's text node. */
  plan(p: HTMLElement, narrow = { lines: 0, by: 0 }, dropCap: Text | null = null): (() => void) | null {
    const s = getComputedStyle(p)
    if (s.textAlign !== 'justify' || s.whiteSpace !== 'normal') return null
    const width = p.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
    if (width <= 0) return null
    const indent = parseFloat(s.textIndent) || 0
    const lineWidth = (l: number) => width - (l === 0 ? indent : 0) - (l < narrow.lines ? narrow.by : 0)
    const runt = width * 0.15
    this.dropCap = dropCap
    // As in TeX: first try without hyphenation, with a strict tolerance; only
    // paragraphs that cannot be set well that way get hyphenated.
    for (const [hyphens, tolerance] of [[false, 1], [true, 2], [true, 6]] as const) {
      if (hyphens && !this.hyphenate && tolerance === 2) continue
      this.hyphens = hyphens
      const para = new Paragraph()
      if (!this.collect(p, para)) return null
      if (!para.items.some((i) => i.type === 'box')) return null
      para.force(null)
      const breaks = breakLines(para.items, lineWidth, tolerance, runt)
      if (breaks) return () => this.apply(p, para, breaks)
    }
    return null
  }

  private collect(el: Element, para: Paragraph): boolean {
    for (const n of el.childNodes) {
      if (n === this.dropCap) continue
      if (n.nodeType === Node.TEXT_NODE) {
        this.text(n as Text, this.fontOf(el), para)
        continue
      }
      if (n.nodeType !== Node.ELEMENT_NODE) continue
      const c = n as HTMLElement
      if (c.localName === 'br') {
        para.force({ kind: 'br' })
        continue
      }
      const s = getComputedStyle(c)
      if (s.display === 'none') continue
      if (c.localName === 'img' || s.display === 'inline-block') {
        para.box(c.getBoundingClientRect().width + parseFloat(s.marginLeft) + parseFloat(s.marginRight))
        continue
      }
      if (s.display !== 'inline' || s.whiteSpace !== 'normal' || s.position === 'absolute' || s.float !== 'none') return false
      if (!this.collect(c, para)) return false
    }
    return true
  }

  private text(node: Text, f: Font, para: Paragraph) {
    const t = node.data
    let i = 0
    while (i < t.length) {
      SPACE.lastIndex = i
      if (SPACE.test(t)) {
        para.space(f.space, { kind: 'space', node, offset: i, length: SPACE.lastIndex - i })
        i = SPACE.lastIndex
        continue
      }
      WORD.lastIndex = i
      WORD.test(t)
      this.word(node, i, t.slice(i, WORD.lastIndex), f, para)
      i = WORD.lastIndex
    }
  }

  /** A word with its break points: hyphenation points, soft hyphens already
   *  in the text, and after dashes inside the word. */
  private word(node: Text, at: number, word: string, f: Font, para: Paragraph) {
    const hy = this.hyphens && this.hyphenate && word.length >= 5 ? this.hyphenate(word) : word
    if (!BREAKS_INSIDE.test(hy)) {
      para.box(this.measure(f, word)) // most words: no break point
      return
    }
    let frag = ''
    let k = 0 // index into 'word'
    const flush = () => {
      if (frag) para.box(this.measure(f, frag))
      frag = ''
    }
    for (let j = 0; j < hy.length; j++) {
      const ch = hy[j]
      if (ch === SHY) {
        if (word[k] === SHY) k++
        if (frag && k < word.length) {
          flush()
          para.push({ type: 'penalty', width: this.measure(f, '-'), penalty: HYPHEN_PENALTY, flagged: true }, { kind: 'hyphen', node, offset: at + k })
        }
        continue
      }
      frag += ch
      k++
      if ((ch === '-' || ch === '–' || ch === '—') && k < word.length && /\p{L}/u.test(word[k])) {
        flush()
        para.push({ type: 'penalty', width: 0, penalty: DASH_PENALTY, flagged: true }, { kind: 'split', node, offset: at + k })
      }
    }
    flush()
  }

  private apply(p: HTMLElement, para: Paragraph, breaks: { position: number; ratio: number }[]) {
    const doc = this.doc
    // later offsets first, so earlier ones in the same text node stay valid
    for (let b = breaks.length - 2; b >= 0; b--) {
      const ref = para.refs[breaks[b].position]
      if (!ref || ref.kind === 'br') continue
      const rest = ref.node.splitText(ref.offset)
      if (ref.kind === 'space') rest.data = rest.data.slice(ref.length)
      if (ref.kind === 'hyphen') {
        // marked, so text positions (anchors.ts) don't count it
        const hy = doc.createElement('span')
        hy.className = 'quire-hy'
        hy.textContent = '-'
        ref.node.after(hy)
      }
      rest.before(doc.createElement('br'))
    }
    // each line's spacing, carried by spans around its text nodes
    const ratios = breaks.map((b) => {
      const forced = para.items[b.position].type === 'penalty' && (para.items[b.position] as { penalty: number }).penalty === -INF
      return forced ? Math.min(0, b.ratio) : b.ratio
    })
    let line = 0
    const walker = doc.createTreeWalker(p, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
    const texts: [Text, number][] = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if ((n as Element).localName === 'br') line++
      else if (n.nodeType === Node.TEXT_NODE && /[ \t\n\r\f]/.test((n as Text).data)) texts.push([n as Text, line])
    }
    for (const [t, l] of texts) {
      const r = ratios[l] ?? 0
      if (Math.abs(r) < 1e-3) continue
      const space = this.fontOf(t.parentElement!).space
      const span = doc.createElement('span')
      span.style.wordSpacing = `${(r * (r > 0 ? STRETCH : SHRINK) * space).toFixed(3)}px`
      t.replaceWith(span)
      span.append(t)
    }
    p.style.setProperty('white-space', 'nowrap', 'important')
    p.style.setProperty('text-align', 'left', 'important')
    p.style.setProperty('text-align-last', 'left', 'important')
  }
}
