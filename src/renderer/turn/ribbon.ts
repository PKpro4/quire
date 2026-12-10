// The ribbon's loose tail: a verlet chain hanging from where it leaves the
// book. Gravity points down the screen, as if the book were tilted toward you.
import type { Vec } from './curl'

const GRAVITY = 1400 // px/s²
const STEP = 1 / 120
const DAMP = 0.992
const ITER = 8

export class Ribbon {
  pts: Vec[] = []
  private prev: Vec[] = []
  private seg = 1
  private acc = 0
  /** index of the point held by a finger, and where the finger is */
  held: { index: number; at: Vec } | null = null

  /** (Re)build a chain of n links of 'seg' px hanging straight down from A. */
  reset(A: Vec, n: number, seg: number) {
    this.seg = seg
    this.pts = Array.from({ length: n + 1 }, (_, i) => ({ x: A.x, y: A.y + i * seg }))
    this.prev = this.pts.map((p) => ({ ...p }))
  }

  get length() {
    return this.pts.length ? (this.pts.length - 1) * this.seg : 0
  }

  /** Move the pinned end; the rest follows through the physics. */
  anchor(A: Vec) {
    if (this.pts.length) this.pts[0] = { ...A }
  }

  /** Push the free part sideways (a page turning past it). */
  kick(vx: number, vy = 0) {
    const n = this.pts.length - 1
    for (let i = 1; i <= n; i++) {
      const f = (i / n) * STEP
      this.prev[i].x -= vx * f
      this.prev[i].y -= vy * f
    }
  }

  nearest(p: Vec) {
    let best = -1
    let bd = Infinity
    this.pts.forEach((q, i) => {
      const d = Math.hypot(q.x - p.x, q.y - p.y)
      if (i > 0 && d < bd) {
        bd = d
        best = i
      }
    })
    return { index: best, dist: bd }
  }

  /** Advance by dt seconds; returns true while it is still moving. */
  step(dt: number): boolean {
    const n = this.pts.length - 1
    if (n < 1) return false
    this.acc = Math.min(this.acc + dt, 0.1)
    let motion = 0
    while (this.acc >= STEP) {
      this.acc -= STEP
      for (let i = 1; i <= n; i++) {
        const p = this.pts[i]
        const q = this.prev[i]
        const vx = (p.x - q.x) * DAMP
        const vy = (p.y - q.y) * DAMP
        this.prev[i] = { ...p }
        p.x += vx
        p.y += vy + GRAVITY * STEP * STEP
        motion = Math.max(motion, Math.abs(vx) + Math.abs(vy))
      }
      for (let k = 0; k < ITER; k++) {
        if (this.held) this.pts[this.held.index] = { ...this.held.at }
        for (let i = 0; i < n; i++) {
          const a = this.pts[i]
          const b = this.pts[i + 1]
          const dx = b.x - a.x
          const dy = b.y - a.y
          const d = Math.hypot(dx, dy) || 1e-6
          const diff = (d - this.seg) / d
          // the anchor and a held point don't move; others share the correction
          const fixedA = i === 0 || this.held?.index === i
          const fixedB = this.held?.index === i + 1
          const wa = fixedA ? 0 : fixedB ? 1 : 0.5
          const wb = fixedB ? 0 : fixedA ? 1 : 0.5
          a.x += dx * diff * wa
          a.y += dy * diff * wa
          b.x -= dx * diff * wb
          b.y -= dy * diff * wb
        }
      }
    }
    return motion > 0.01 || !!this.held
  }
}
