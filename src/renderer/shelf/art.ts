// What a book looks like on the shelf: its cloth colour, the spine with its
// gilt title, and a cover (the book's own picture, or a plain cloth cover
// with the title stamped on it). All drawn with Canvas 2D, then uploaded.
//
// The spine canvas carries a gilt mask in its alpha channel: alpha 1 is
// cloth, alpha GILT is foil, which the shader makes shine.
import type { ShelfBook } from '../../preload/index'

export const GILT = 0.5
const CLOTHS = ['#5b1f1f', '#1f3a5b', '#25452f', '#6b4a1c', '#3d2a4f', '#2f3b3f', '#6a2c3a', '#1c2a38', '#4b3a2a', '#304a4a']
const FONT = 'Alegreya, Lora, serif'

export type Look = { cloth: string; light: boolean } // light: a pale binding, so dark lettering

export function hash(s: string) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return (h >>> 0) / 4294967296
}

/** The binding's colour: from the cover picture if there is one, else from the title. */
export function lookOf(book: ShelfBook, cover: ImageBitmap | null): Look {
  if (!cover) return { cloth: CLOTHS[Math.floor(hash(book.path) * CLOTHS.length)], light: false }
  const c = document.createElement('canvas')
  c.width = c.height = 8
  const g = c.getContext('2d', { willReadFrequently: true })!
  g.drawImage(cover, 0, 0, 8, 8)
  const d = g.getImageData(0, 0, 8, 8).data
  // the most colourful of the cover's darker half reads as "its colour"
  let best = [0, 0, 0]
  let score = -1
  let sum = [0, 0, 0]
  for (let i = 0; i < d.length; i += 4) {
    const [r, gg, b] = [d[i], d[i + 1], d[i + 2]]
    sum = [sum[0] + r, sum[1] + gg, sum[2] + b]
    const sat = Math.max(r, gg, b) - Math.min(r, gg, b)
    const lum = 0.3 * r + 0.59 * gg + 0.11 * b
    const s = sat * (lum < 170 ? 1 : 0.3)
    if (s > score) [score, best] = [s, [r, gg, b]]
  }
  const avg = sum.map((v) => v / 64)
  const lumAvg = 0.3 * avg[0] + 0.59 * avg[1] + 0.11 * avg[2]
  if (score < 40) {
    // a grey or white cover: a pale or a dark binding to match
    const light = lumAvg > 150
    const v = light ? [226, 216, 196] : avg.map((x) => x * 0.6)
    return { cloth: `rgb(${v.map(Math.round).join(',')})`, light }
  }
  const lum = 0.3 * best[0] + 0.59 * best[1] + 0.11 * best[2]
  const k = lum > 110 ? 110 / lum : 1 // deep enough for gilt to stand out
  return { cloth: `rgb(${best.map((x) => Math.round(x * k)).join(',')})`, light: false }
}

const ink = (look: Look) => (look.light ? '#2a2018' : '#e2c27a')

/** Writes text with the gilt mask (alpha GILT) under it, unless the binding is light (printed, not foiled). */
function stamp(g: CanvasRenderingContext2D, look: Look, draw: () => void) {
  g.fillStyle = ink(look)
  g.strokeStyle = ink(look)
  draw()
  if (look.light) return
  g.save()
  g.globalCompositeOperation = 'destination-out'
  g.globalAlpha = 1 - GILT
  draw()
  g.restore()
}

/** Shrinks the font until the text fits the width. */
function fit(g: CanvasRenderingContext2D, text: string, size: number, maxW: number, style = '') {
  let s = size
  for (;;) {
    g.font = `${style} ${s}px ${FONT}`
    if (g.measureText(text).width <= maxW || s <= 7) return s
    s = Math.max(7, Math.floor(s * 0.92))
  }
}

/** A spine: w x h px, title running down it, author at the foot, bands at head and tail. */
export function spineCanvas(book: ShelfBook, look: Look, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')!
  g.fillStyle = look.cloth
  g.fillRect(0, 0, w, h)
  // a rounded spine: lighter in the middle
  const shade = g.createLinearGradient(0, 0, w, 0)
  shade.addColorStop(0, 'rgb(0 0 0 / 0.28)')
  shade.addColorStop(0.35, 'rgb(255 255 255 / 0.05)')
  shade.addColorStop(0.65, 'rgb(255 255 255 / 0.02)')
  shade.addColorStop(1, 'rgb(0 0 0 / 0.3)')
  g.fillStyle = shade
  g.fillRect(0, 0, w, h)
  const band = (y: number) =>
    stamp(g, look, () => {
      g.fillRect(w * 0.12, y, w * 0.76, Math.max(1, h * 0.004))
      g.fillRect(w * 0.12, y + h * 0.012, w * 0.76, Math.max(1, h * 0.0025))
    })
  band(h * 0.05)
  band(h * 0.93)
  // title down the spine (head at the top), author across the foot or down too
  const author = book.author.split(/[,&;]| and /)[0].trim()
  const surname = author.includes(' ') ? author.split(' ').at(-1)! : author
  g.save()
  g.translate(w / 2, h * 0.1)
  g.rotate(Math.PI / 2)
  g.textBaseline = 'middle'
  const room = h * (surname ? 0.62 : 0.78)
  fit(g, book.title, Math.min(w * 0.5, 30), room, 'small-caps')
  stamp(g, look, () => g.fillText(book.title, 0, 0))
  if (surname) {
    const s = fit(g, surname, Math.min(w * 0.36, 20), h * 0.14, 'italic')
    g.font = `italic ${s}px ${FONT}`
    stamp(g, look, () => g.fillText(surname, h * 0.68, 0))
  }
  g.restore()
  return c
}

/** The front cover: the book's own picture, or cloth with the title stamped in a frame. */
export function coverCanvas(book: ShelfBook, look: Look, picture: ImageBitmap | null, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')!
  if (picture) {
    g.drawImage(picture, 0, 0, w, h)
    return c
  }
  g.fillStyle = look.cloth
  g.fillRect(0, 0, w, h)
  // the hinge near the spine
  const hinge = g.createLinearGradient(0, 0, w * 0.08, 0)
  hinge.addColorStop(0, 'rgb(0 0 0 / 0.35)')
  hinge.addColorStop(1, 'rgb(0 0 0 / 0)')
  g.fillStyle = hinge
  g.fillRect(0, 0, w * 0.08, h)
  const m = w * 0.1
  stamp(g, look, () => {
    g.lineWidth = Math.max(1, w * 0.006)
    g.strokeRect(m, m, w - 2 * m, h - 2 * m)
    g.strokeRect(m + w * 0.02, m + w * 0.02, w - 2 * m - w * 0.04, h - 2 * m - w * 0.04)
  })
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  // the title, wrapped onto up to four lines
  const words = book.title.split(/\s+/)
  const maxW = w - 2 * m - w * 0.12
  let size = Math.round(w * 0.1)
  let lines: string[] = []
  for (; size > 10; size = Math.floor(size * 0.9)) {
    g.font = `small-caps ${size}px ${FONT}`
    lines = []
    let line = ''
    for (const word of words) {
      const t = line ? `${line} ${word}` : word
      if (g.measureText(t).width > maxW && line) {
        lines.push(line)
        line = word
      } else line = t
    }
    lines.push(line)
    if (lines.length <= 4 && lines.every((l) => g.measureText(l).width <= maxW)) break
  }
  const top = h * 0.36 - ((lines.length - 1) * size * 1.15) / 2
  stamp(g, look, () => lines.forEach((l, i) => g.fillText(l, w / 2, top + i * size * 1.15)))
  g.font = `${Math.round(w * 0.06)}px ${FONT}`
  stamp(g, look, () => g.fillText('❦', w / 2, h * 0.6))
  if (book.author) {
    const s = fit(g, book.author, Math.round(w * 0.055), maxW, 'italic')
    g.font = `italic ${s}px ${FONT}`
    stamp(g, look, () => g.fillText(book.author, w / 2, h * 0.75))
  }
  return c
}
