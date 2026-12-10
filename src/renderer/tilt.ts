// Tilt parallax input. The view leans a little as the device is tilted
// (accelerometer) or as the mouse moves over the window. Tilt is measured
// against a slowly following resting angle, so however you hold the device,
// at rest the view is straight on.
//
// The result is a shear: geometry at height z shifts by z × value on screen.
// The text lies at z = 0 and never moves.

const MAX = 0.12
const GAIN = 0.5 // view shear per g of tilt
const REST_S = 3 // how fast a new holding angle becomes the neutral one
const SMOOTH_S = 0.12 // the sensor updates at ~10 Hz; smooth between samples
const MOUSE = 0.06

export class Tilt {
  value = { x: 0, y: 0 }
  private g: { x: number; y: number } | null = null // gravity in the screen plane (x right, y down)
  private rest = { x: 0, y: 0 }
  private mouse = { x: 0, y: 0 }
  /** self-test: hold the view at this tilt */
  fixed: { x: number; y: number } | null = null

  /** Gravity in g along the device axes (x right, y up, z out of the screen). */
  accel(gx: number, gy: number, gz: number) {
    const n = Math.hypot(gx, gy, gz) || 1
    let x = gx / n
    let y = -gy / n
    // the compositor may have rotated the screen (tablet held in portrait)
    const a = ((screen.orientation?.angle ?? 0) * Math.PI) / 180
    ;[x, y] = [x * Math.cos(a) + y * Math.sin(a), -x * Math.sin(a) + y * Math.cos(a)]
    if (!this.g) this.rest = { x, y }
    this.g = { x, y }
  }

  /** Mouse position in -1..1 over the window: the view leans away from it. */
  pointer(x: number, y: number) {
    this.mouse = { x, y }
  }

  /** Advance by dt seconds; returns true while the view is still moving. */
  step(dt: number): boolean {
    let tx = -this.mouse.x * MOUSE
    let ty = -this.mouse.y * MOUSE
    if (this.g) {
      const k = 1 - Math.exp(-dt / REST_S)
      this.rest.x += (this.g.x - this.rest.x) * k
      this.rest.y += (this.g.y - this.rest.y) * k
      tx += (this.g.x - this.rest.x) * GAIN
      ty += (this.g.y - this.rest.y) * GAIN
    }
    if (this.fixed) ({ x: tx, y: ty } = this.fixed)
    tx = Math.max(-MAX, Math.min(MAX, tx))
    ty = Math.max(-MAX, Math.min(MAX, ty))
    const k = 1 - Math.exp(-dt / SMOOTH_S)
    const dx = (tx - this.value.x) * k
    const dy = (ty - this.value.y) * k
    this.value = { x: this.value.x + dx, y: this.value.y + dy }
    return Math.abs(tx - this.value.x) + Math.abs(ty - this.value.y) > 2e-4
  }
}
