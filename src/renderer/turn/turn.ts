// One page turn in progress: follows a finger 1:1 while dragging, then a
// spring carries it to rest flat or fully turned.
import { solveCurl, type Curl, type Rect, type Vec } from './curl'

export type TurnSetup = {
  leaf: Rect
  spineX: number
  P0: Vec // grab point on the leaf in its flat position
  startsTurned: boolean // single-page backward turn: the leaf starts flipped over
}

const OMEGA = 15 // spring stiffness (rad/s)
const ZETA = 0.78 // a little under critical damping: lands with a slight flutter
const FLICK = 350 // px/s along the turn direction that counts as a flick

export class Turn {
  readonly Pm: Vec // P0 mirrored across the spine = fully turned
  P: Vec
  V: Vec = { x: 0, y: 0 }
  dragging = true
  target: 'flat' | 'turned' | null = null
  private samples: { t: number; x: number; y: number }[] = []
  private e: Vec // unit direction from flat to turned
  private len: number

  constructor(readonly setup: TurnSetup) {
    const { P0, spineX } = setup
    this.Pm = { x: 2 * spineX - P0.x, y: P0.y }
    this.P = setup.startsTurned ? { ...this.Pm } : { ...P0 }
    this.len = Math.abs(this.Pm.x - P0.x)
    this.e = { x: Math.sign(this.Pm.x - P0.x), y: 0 }
  }

  private along(P: Vec) {
    return (P.x - this.setup.P0.x) * this.e.x + (P.y - this.setup.P0.y) * this.e.y
  }

  /** Where the page is drawn. While animating, overshoot past either rest
   *  position is reflected back, so the sheet bounces instead of passing through. */
  private visibleP(): Vec {
    if (this.dragging) return this.P
    const u = this.along(this.P)
    const r = u < 0 ? -u : u > this.len ? 2 * this.len - u : u
    return { x: this.P.x + (r - u) * this.e.x, y: this.P.y + (r - u) * this.e.y }
  }

  progress(): number {
    return Math.min(1, Math.max(0, this.along(this.visibleP()) / this.len))
  }

  curl(rMax: number): Curl | null {
    const { P0, leaf, spineX } = this.setup
    return solveCurl(P0, this.visibleP(), leaf, spineX, rMax, this.progress())
  }

  drag(P: Vec, now: number) {
    this.P = P
    this.samples.push({ t: now, x: P.x, y: P.y })
    while (this.samples.length > 2 && now - this.samples[0].t > 80) this.samples.shift()
  }

  /** Let go: a flick decides by direction, otherwise whichever side is closer. */
  release(now: number) {
    const s = this.samples
    const first = s[0]
    const last = s[s.length - 1]
    const dt = last && first && now - first.t > 0 ? (last.t - first.t) / 1000 : 0
    const V = dt > 0.005 && now - last.t < 60 ? { x: (last.x - first.x) / dt, y: (last.y - first.y) / dt } : { x: 0, y: 0 }
    const flick = V.x * this.e.x + V.y * this.e.y
    const target = Math.abs(flick) > FLICK ? (flick > 0 ? 'turned' : 'flat') : this.progress() > 0.5 ? 'turned' : 'flat'
    this.launch(target, V)
  }

  launch(target: 'flat' | 'turned', V: Vec) {
    this.dragging = false
    this.target = target
    this.V = { ...V }
  }

  private targetP(): Vec {
    return this.target === 'turned' ? this.Pm : this.setup.P0
  }

  /** Advance the spring; returns true once the page has come to rest. */
  step(dt: number): boolean {
    if (this.dragging || !this.target) return false
    const T = this.targetP()
    const k = OMEGA * OMEGA
    const c = 2 * ZETA * OMEGA
    let left = Math.min(dt, 0.05)
    while (left > 0) {
      const h = Math.min(left, 0.004)
      left -= h
      this.V.x += (-k * (this.P.x - T.x) - c * this.V.x) * h
      this.V.y += (-k * (this.P.y - T.y) - c * this.V.y) * h
      this.P.x += this.V.x * h
      this.P.y += this.V.y * h
    }
    return Math.hypot(this.P.x - T.x, this.P.y - T.y) < 0.5 && Math.hypot(this.V.x, this.V.y) < 15
  }
}
