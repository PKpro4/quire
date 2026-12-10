// Text positions that survive re-typesetting. Line breaking splits text
// nodes, swaps spaces for <br>s and adds hyphens, so DOM paths (and CFIs)
// change with every layout; the count of non-whitespace characters before a
// point does not. An offset is "the position before the n-th non-whitespace
// character of the section", counting only the book's own text.

const SKIP = '.quire-hy, .quire-ornament, script, style'
const WS = /\s/
const WORD = /[\p{L}\p{N}'’\-]/u

type TextIndex = { nodes: Text[]; starts: number[]; total: number }
const indexes = new WeakMap<Document, TextIndex>()

const solid = (s: string) => {
  let n = 0
  for (const c of s) if (!WS.test(c)) n++
  return n
}

/** The section's text nodes with the offset each starts at (built once per laid-out document). */
export function textIndex(doc: Document): TextIndex {
  let ix = indexes.get(doc)
  if (ix) return ix
  ix = { nodes: [], starts: [], total: 0 }
  const w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) {
    ix.nodes.push(n)
    ix.starts.push(ix.total)
    ix.total += solid(n.data)
  }
  indexes.set(doc, ix)
  return ix
}

/** Offset of a DOM position (e.g. from caretPositionFromPoint). */
export function toOffset(doc: Document, node: Node, off: number): number {
  const ix = textIndex(doc)
  const i = ix.nodes.indexOf(node as Text)
  if (i >= 0) return ix.starts[i] + solid((node as Text).data.slice(0, off))
  // an element position: the first text after it
  const r = doc.createRange()
  r.setStart(node, off)
  let lo = 0
  let hi = ix.nodes.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (r.comparePoint(ix.nodes[mid], 0) < 0) lo = mid + 1
    else hi = mid
  }
  return lo < ix.nodes.length ? ix.starts[lo] : ix.total
}

/** The DOM position before character 'offset' (or after the last one). */
export function toPosition(doc: Document, offset: number): { node: Text; off: number } | null {
  const ix = textIndex(doc)
  if (!ix.nodes.length) return null
  let lo = 0
  let hi = ix.nodes.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (ix.starts[mid] <= offset) lo = mid
    else hi = mid - 1
  }
  // skip nodes holding only whitespace, so the position lands before a character
  let i = lo
  while (i < ix.nodes.length - 1 && ix.starts[i] + solid(ix.nodes[i].data) <= offset) i++
  const node = ix.nodes[i]
  let need = offset - ix.starts[i]
  for (let k = 0; k < node.data.length; k++) {
    if (WS.test(node.data[k])) continue
    if (need-- === 0) return { node, off: k }
  }
  return { node, off: node.data.length }
}

/** A Range over characters [start, end). */
export function rangeOf(doc: Document, start: number, end: number): Range | null {
  const a = toPosition(doc, start)
  const b = toPosition(doc, Math.max(start, end - 1))
  if (!a || !b) return null
  const r = doc.createRange()
  r.setStart(a.node, a.off)
  r.setEnd(b.node, Math.min(b.node.data.length, b.off + 1))
  return r
}

/** The book's text in [start, end), without the hyphens line breaking added. */
export function textOf(doc: Document, start: number, end: number) {
  const r = rangeOf(doc, start, end)
  if (!r) return ''
  const ix = textIndex(doc)
  let out = ''
  let prev: Text | null = null
  for (const n of ix.nodes) {
    if (!r.intersectsNode(n)) continue
    const a = n === r.startContainer ? r.startOffset : 0
    const b = n === r.endContainer ? r.endOffset : n.data.length
    // a line break that replaced a space is a space again
    if (prev && !joined(doc, prev, n)) out += ' '
    out += n.data.slice(a, b)
    prev = n
  }
  return out.replace(/\s+/g, ' ').trim()
}

/** Between two adjacent text nodes, does a word go on? Not across a line
 *  break that replaced a space; yes across a hyphenation break or a tag. */
function joined(doc: Document, a: Text, b: Text) {
  if (WS.test(a.data.at(-1) ?? ' ') || WS.test(b.data[0] ?? ' ')) return false
  const r = doc.createRange()
  r.setStartAfter(a)
  r.setEndBefore(b)
  const between = r.cloneContents()
  return !between.querySelector('br') || !!between.querySelector('.quire-hy')
}

/** The word around 'offset' as [start, end), or null if there is no word there. */
export function wordAt(doc: Document, offset: number): [number, number] | null {
  const ix = textIndex(doc)
  const p = toPosition(doc, offset)
  if (!p || !WORD.test(p.node.data[p.off] ?? '')) return null
  let i = ix.nodes.indexOf(p.node)
  // walk back to the word's first character
  let start = offset
  let node = p.node
  let k = p.off
  for (;;) {
    if (k > 0) {
      if (!WORD.test(node.data[k - 1])) break
      k--
      start--
      continue
    }
    if (i === 0 || !joined(doc, ix.nodes[i - 1], node) || !WORD.test(ix.nodes[i - 1].data.at(-1)!)) break
    node = ix.nodes[--i]
    k = node.data.length
  }
  // and forward to its end
  let end = offset + 1
  i = ix.nodes.indexOf(p.node)
  node = p.node
  k = p.off + 1
  for (;;) {
    if (k < node.data.length) {
      if (!WORD.test(node.data[k])) break
      k++
      end++
      continue
    }
    if (i === ix.nodes.length - 1 || !joined(doc, node, ix.nodes[i + 1]) || !WORD.test(ix.nodes[i + 1].data[0])) break
    node = ix.nodes[++i]
    k = 0
  }
  // trailing apostrophes and dashes are punctuation, not part of the word
  const text = textOf(doc, start, end)
  const trim = text.length - text.replace(/['’\-]+$/, '').length
  const lead = text.length - text.replace(/^['’\-]+/, '').length
  return end - trim > start + lead ? [start + lead, end - trim] : null
}

/** Client rects of [start, end), merged into one rect per line piece. */
export function rectsOf(doc: Document, start: number, end: number): DOMRect[] {
  const r = rangeOf(doc, start, end)
  if (!r) return []
  const out: DOMRect[] = []
  for (const c of r.getClientRects()) {
    if (c.width < 0.5 || c.height < 0.5) continue
    const last = out[out.length - 1]
    if (last && Math.abs(last.top - c.top) < c.height * 0.5 && c.left <= last.right + 2 && c.left >= last.left - 2) {
      const right = Math.max(last.right, c.right)
      out[out.length - 1] = new DOMRect(last.left, Math.min(last.top, c.top), right - last.left, Math.max(last.bottom, c.bottom) - Math.min(last.top, c.top))
    } else out.push(new DOMRect(c.left, c.top, c.width, c.height))
  }
  return out
}

// ---------------------------------------------------------------- footnotes

const OPS = 'http://www.idpf.org/2007/ops'
const typeOf = (el: Element) => `${el.getAttributeNS(OPS, 'type') ?? ''} ${el.getAttribute('epub:type') ?? ''} ${el.getAttribute('role') ?? ''}`

/** Is this link a footnote reference? */
export function isNoteRef(a: Element, target: Element | null) {
  if (/noteref/.test(typeOf(a))) return true
  if (target && /footnote|endnote|rearnote|\bnote\b/.test(typeOf(target) + ' ' + typeOf(target.parentElement ?? target))) return true
  const t = a.textContent?.trim() ?? ''
  const small = /^[[(]?[\d*†‡§a-z]{1,3}[\])]?$/i.test(t)
  return small && (!!a.closest('sup') || /note|fn/i.test(`${a.className} ${a.id} ${a.getAttribute('href')}`))
}

/** The element a footnote link points at, as the block to show: an empty
 *  anchor stands for its paragraph. */
export function noteBlock(target: Element): Element {
  let el = target
  while (el.parentElement && (el.textContent?.trim().length ?? 0) < 2 && el.localName !== 'body') el = el.parentElement
  if (/^(a|span|sup)$/.test(el.localName) && el.parentElement) el = el.parentElement
  return el
}

const KEEP = new Set(['p', 'i', 'em', 'b', 'strong', 'sup', 'sub', 'br', 'small', 'cite', 'blockquote'])

/** The block's content as harmless HTML: only plain formatting tags, no
 *  attributes, and no link back to the reference. */
export function cleanHTML(el: Element, back: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const walk = (n: Node): string => {
    if (n.nodeType === Node.TEXT_NODE) return esc((n as Text).data)
    if (n.nodeType !== Node.ELEMENT_NODE) return ''
    const e = n as Element
    if (e.localName === 'a' && back && (e.getAttribute('href') ?? '').endsWith(back)) return ''
    const inner = [...e.childNodes].map(walk).join('')
    const tag = e.localName === 'div' ? 'p' : e.localName
    return KEEP.has(tag) ? (tag === 'br' ? '<br>' : `<${tag}>${inner}</${tag}>`) : inner
  }
  return walk(el).trim()
}
