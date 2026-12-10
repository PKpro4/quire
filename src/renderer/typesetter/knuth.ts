// Knuth–Plass line breaking (Knuth & Plass, "Breaking Paragraphs into Lines",
// 1981): choose the breaks of a whole paragraph at once so that the spacing
// is as even as possible from line to line, instead of filling each line
// greedily. Even spacing is what keeps justified text free of rivers.

export type Item =
  | { type: 'box'; width: number }
  | { type: 'glue'; width: number; stretch: number; shrink: number; noBreak?: boolean }
  | { type: 'penalty'; width: number; penalty: number; flagged: boolean }

export type Break = { position: number; ratio: number }

export const INF = 10_000

const LINE_PENALTY = 10
const FLAGGED_DEMERITS = 3000 // two hyphenated lines in a row
const FITNESS_DEMERITS = 3000 // a tight line next to a loose one
const RUNT_DEMERITS = 5000 // a last line much shorter than the indent-plus-a-word

type Node = { position: number; line: number; fitness: number; width: number; stretch: number; shrink: number; demerits: number; ratio: number; prev: Node | null }

const fitnessOf = (r: number) => (r < -0.5 ? 0 : r <= 0.5 ? 1 : r <= 1 ? 2 : 3)

/** Breakpoints (indices into items) with each line's adjustment ratio, or
 *  null if no set of breaks keeps every line within 'tolerance'. The last
 *  item must be a forced break (penalty -INF). */
export function breakLines(items: Item[], lineWidth: (line: number) => number, tolerance: number, runtWidth = 0): Break[] | null {
  // running sums up to (not including) item i
  let sumW = 0
  let sumY = 0
  let sumZ = 0
  let active: Node[] = [{ position: 0, line: 0, fitness: 1, width: 0, stretch: 0, shrink: 0, demerits: 0, ratio: 0, prev: null }]

  const ratio = (a: Node, i: number, line: number) => {
    let w = sumW - a.width
    const it = items[i]
    if (it.type === 'penalty') w += it.width
    const target = lineWidth(line)
    if (w < target) {
      const y = sumY - a.stretch
      return y > 0 ? (target - w) / y : INF
    }
    if (w > target) {
      const z = sumZ - a.shrink
      return z > 0 ? (target - w) / z : -INF
    }
    return 0
  }

  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const legal =
      (it.type === 'penalty' && it.penalty < INF) ||
      (it.type === 'glue' && !it.noBreak && i > 0 && items[i - 1].type === 'box')
    if (legal) {
      const penalty = it.type === 'penalty' ? it.penalty : 0
      const flagged = it.type === 'penalty' && it.flagged
      const best: (Node | null)[] = [null, null, null, null]
      const next: Node[] = []
      for (const a of active) {
        const r = ratio(a, i, a.line)
        if (r < -1) continue // overfull: a can never start this line
        next.push(a)
        if (r > tolerance) continue
        let d = (LINE_PENALTY + 100 * Math.abs(r) ** 3) ** 2
        if (penalty >= 0) d += penalty ** 2
        else if (penalty > -INF) d -= penalty ** 2
        const prevItem = items[a.position]
        if (flagged && prevItem?.type === 'penalty' && prevItem.flagged && a.position > 0) d += FLAGGED_DEMERITS
        const f = fitnessOf(r)
        if (Math.abs(f - a.fitness) > 1) d += FITNESS_DEMERITS
        if (penalty === -INF && a.line > 0 && runtWidth > 0 && sumW - a.width < runtWidth) d += RUNT_DEMERITS
        d += a.demerits
        if (!best[f] || d < best[f]!.demerits) best[f] = { position: i, line: a.line + 1, fitness: f, width: 0, stretch: 0, shrink: 0, demerits: d, ratio: r, prev: a }
      }
      active = next
      // the sums after a break skip the glue and penalties that vanish at it
      let w = sumW
      let y = sumY
      let z = sumZ
      for (let j = i; j < items.length; j++) {
        const x = items[j]
        if (x.type === 'box' || (x.type === 'penalty' && x.penalty === -INF && j > i)) break
        if (x.type === 'glue') {
          w += x.width
          y += x.stretch
          z += x.shrink
        }
      }
      for (const b of best) if (b) active.push({ ...b, width: w, stretch: y, shrink: z })
      if (penalty === -INF) active = active.filter((a) => a.position === i) // nothing reaches past a forced break
      if (!active.length) return null
    }
    if (it.type === 'box') sumW += it.width
    else if (it.type === 'glue') {
      sumW += it.width
      sumY += it.stretch
      sumZ += it.shrink
    }
  }
  let end: Node | null = null
  for (const a of active) if (a.position === items.length - 1 && (!end || a.demerits < end.demerits)) end = a
  if (!end) return null
  const out: Break[] = []
  for (let n: Node | null = end; n && n.prev; n = n.prev) out.push({ position: n.position, ratio: n.ratio })
  return out.reverse()
}
