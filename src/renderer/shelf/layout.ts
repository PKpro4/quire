// Where everything stands. World space = CSS px at the front edge of the
// shelves (z = 0), x right, y down, z toward the viewer; the back panel is at
// z = -depth. One long bookcase of bays, panned sideways. The top shelf of the
// first bay shows the books being read face out; the rest stand spine out,
// by author.
import type { ShelfBook } from '../../preload/index'
import { hash } from './art'

export type Box = { x: number; y: number; z: number; w: number; h: number; d: number } // centre and size
export type Placed = {
  book: ShelfBook
  face: boolean // face out (cover to the viewer) instead of spine out
  /** book-local size: thickness (x), height (y), cover width (z) */
  T: number
  H: number
  W: number
  /** where it stands: centre, and the turn and lean that show it */
  pos: [number, number, number]
  yaw: number // about y; -pi/2 turns the front cover to the viewer
  pitch: number // about x after the yaw: > 0 leans the top back against the panel
  aspect: number // cover height / width, for its texture
}
export type Shelves = {
  books: Placed[]
  wood: Box[] // boards, sides, dividers, crown and plinth
  back: Box // the back panel
  width: number // of the whole bookcase
  depth: number
  rowH: number
  top: number // y of the inside top of the first row
  rows: number
}

const COVER_ASPECT = 1.5 // a book with no picture: 2 : 3

/** A guess at the number of pages when it has never been laid out. */
function pagesOf(b: ShelfBook) {
  if (b.pages) return b.pages
  const perPage = /\.pdf$/i.test(b.path) ? 60_000 : /\.cbz$/i.test(b.path) ? 400_000 : 1_800
  return Math.min(900, Math.max(60, b.size / perPage))
}

const surname = (a: string) => (a.split(/[,&;]| and /)[0].trim().split(' ').at(-1) ?? '').toLowerCase()

export function layOut(list: ShelfBook[], view: { w: number; h: number }, aspects: Map<string, number>): Shelves {
  const rows = Math.max(1, Math.round(view.h / 380))
  const crown = view.h * 0.045
  const plinth = view.h * 0.06
  const board = Math.max(8, view.h * 0.022)
  const rowH = (view.h - crown - plinth - (rows - 1) * board) / rows
  const depth = rowH * 0.78
  const side = Math.max(14, view.w * 0.018)
  const bayInner = Math.min(rowH * 3.4, view.w - 2 * side - 40)
  const gap = 1.2

  const reading = list.filter((b) => b.opened > 0).sort((a, b) => b.opened - a.opened)
  const rest = list
    .filter((b) => !reading.includes(b))
    .sort((a, b) => surname(a.author).localeCompare(surname(b.author)) || a.title.localeCompare(b.title))

  const placed: Placed[] = []
  const rowY = (r: number) => crown + r * (rowH + board) + rowH // the shelf the row stands on
  const sizeOf = (b: ShelfBook) => {
    const H = rowH * 0.8 * (0.86 + 0.14 * hash(b.path + 'h'))
    const aspect = aspects.get(b.path) ?? COVER_ASPECT
    const W = Math.min(depth * 0.92, H / aspect)
    const T = Math.max(H * 0.06, Math.min(H * 0.3, H * (0.035 + pagesOf(b) / 2600)))
    return { H, W, T, aspect }
  }

  let bay = 0
  let row = 0
  let x = side // left inside edge of the current bay
  const bayLeft = (k: number) => side + k * (bayInner + side)
  const next = () => {
    row++
    if (row >= rows) {
      row = 0
      bay++
    }
    x = bayLeft(bay)
  }

  // face out, leaning back a little, on the top shelf of the first bay
  if (reading.length) {
    for (const b of reading) {
      const s = sizeOf(b)
      const H = Math.min(s.H, rowH * 0.86)
      const W = H / s.aspect
      if (x + W + 10 > bayLeft(bay) + bayInner) break
      const lean = 0.1
      const y = rowY(0)
      // standing on the shelf's front part, its top resting against the panel
      placed.push({ book: b, face: true, T: s.T, H, W, aspect: s.aspect, pos: [x + 6 + W / 2, y - (H / 2) * Math.cos(lean) - (s.T / 2) * Math.sin(lean), -depth + (s.T / 2) * Math.cos(lean) + (H / 2) * Math.sin(lean) + 1], yaw: -Math.PI / 2, pitch: lean })
      x += W + 14
    }
    rest.unshift(...reading.slice(placed.length))
    x += 10 // then the spines carry on along the same shelf
  }
  for (const b of rest) {
    const s = sizeOf(b)
    if (x + s.T > bayLeft(bay) + bayInner) next()
    const y = rowY(row)
    placed.push({ book: b, face: false, ...s, pos: [x + s.T / 2, y - s.H / 2, -depth * 0.05 - s.W / 2], yaw: 0, pitch: 0 }) // spines lined up near the front
    x += s.T + gap
  }

  const bays = bay + 1
  const width = side + bays * (bayInner + side)
  const wood: Box[] = []
  for (let k = 0; k <= bays; k++) wood.push({ x: k * (bayInner + side) + side / 2, y: view.h / 2, z: -depth / 2, w: side, h: view.h, d: depth + 4 })
  for (let r = 0; r < rows - 1; r++) wood.push({ x: width / 2, y: rowY(r) + board / 2, z: -depth / 2, w: width, h: board, d: depth })
  wood.push({ x: width / 2, y: crown / 2, z: -depth / 2 + 2, w: width + 8, h: crown, d: depth + 8 })
  wood.push({ x: width / 2, y: view.h - plinth / 2, z: -depth / 2 + 2, w: width + 8, h: plinth, d: depth + 8 })
  return {
    books: placed,
    wood,
    back: { x: width / 2, y: view.h / 2, z: -depth - 2, w: width, h: view.h, d: 4 },
    width,
    depth,
    rowH,
    top: crown,
    rows,
  }
}
