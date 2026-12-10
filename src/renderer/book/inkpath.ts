// A pen stroke as a filled outline whose width follows the pen's pressure.
// Shared by the live stroke (reader window) and the stroke drawn into the
// page (typesetter window), so both look the same.

export const INK = '#1d2742' // blue-black fountain-pen ink
const MIN = 0.5 // line width at the lightest touch, CSS px
const MAX = 2.6 // and at full pressure

const width = (p: number) => MIN + (MAX - MIN) * Math.min(1, Math.max(0, p))

/** SVG path data for points [x, y, pressure, ...], shifted by (dx, dy). */
export function strokePath(pts: number[], dx = 0, dy = 0): string {
  const n = pts.length / 3
  if (n === 0) return ''
  const x = (i: number) => pts[3 * i] + dx
  const y = (i: number) => pts[3 * i + 1] + dy
  const f = (v: number) => v.toFixed(2)
  const dot = (i: number) => {
    const r = width(pts[3 * i + 2]) / 2
    return `M${f(x(i) - r)} ${f(y(i))}a${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-2 * r)} 0Z`
  }
  if (n === 1) return dot(0)
  const left: string[] = []
  const right: string[] = []
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1)
    const b = Math.min(n - 1, i + 1)
    let nx = -(y(b) - y(a))
    let ny = x(b) - x(a)
    const l = Math.hypot(nx, ny) || 1
    const r = width(pts[3 * i + 2]) / 2
    nx = (nx / l) * r
    ny = (ny / l) * r
    left.push(`${f(x(i) + nx)} ${f(y(i) + ny)}`)
    right.push(`${f(x(i) - nx)} ${f(y(i) - ny)}`)
  }
  // the outline, plus round ends
  return `M${left.join('L')}L${right.reverse().join('L')}Z${dot(0)}${dot(n - 1)}`
}
