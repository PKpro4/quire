// The reading room: a desk lamp the reader can move, and the ambient mode.
// The lamp hangs above a point of the desk; that point and its height give
// the light direction for every shadow, highlight and sheen, and a soft pool
// of light that is brighter near the lamp.

export type Ambient = {
  label: string
  color: number[] // light colour
  exposure: number // overall brightness
  pool: number // how much brighter it is near the lamp (0 = even light)
  shadow: number // shadow strength
  soft: number // penumbra width
  flicker: number // candle flame
  glow: string // the lamp knob's colour
}

export const AMBIENTS: Record<string, Ambient> = {
  lamp: { label: 'Warm lamp', color: [1, 0.96, 0.88], exposure: 1, pool: 0.35, shadow: 1, soft: 1, flicker: 0, glow: '#ffd9a0' },
  daylight: { label: 'Daylight', color: [0.97, 0.99, 1.03], exposure: 1.04, pool: 0, shadow: 0.7, soft: 1.8, flicker: 0, glow: '#e8f0ff' },
  candle: { label: 'Candle', color: [1, 0.8, 0.56], exposure: 0.88, pool: 0.8, shadow: 1.1, soft: 1.3, flicker: 1, glow: '#ffb060' },
  night: { label: 'Night', color: [0.95, 0.84, 0.7], exposure: 0.5, pool: 0.5, shadow: 0.9, soft: 1.2, flicker: 0, glow: '#c08850' },
}

export type LightState = {
  dir: number[] // unit vector toward the light (book space: x right, y down, z up)
  color: number[] // colour × exposure
  lamp: number[] // lamp point x, y and height (CSS px)
  pool: number
  shadow: number
  soft: number
}

/** Lamp knob position in window fractions → light for a book centred at c whose page is pageH tall. */
export function lightFor(knob: [number, number], ambient: Ambient, view: { w: number; h: number }, c: { x: number; y: number }, pageH: number, t: number): LightState {
  let x = knob[0] * view.w
  let y = knob[1] * view.h
  let bright = 1
  if (ambient.flicker) {
    // a flame: a few incommensurate wobbles, never a regular pulse
    const n = Math.sin(t * 10.7) * 0.5 + Math.sin(t * 17.3 + 1.3) * 0.3 + Math.sin(t * 29.1 + 4.1) * 0.2
    const m = Math.sin(t * 3.1 + 0.7) * 0.6 + Math.sin(t * 5.9) * 0.4
    bright = 1 + 0.045 * n + 0.025 * m
    x += 3 * m
    y += 2 * n
  }
  const height = 1.2 * pageH
  const d = [x - c.x, y - c.y, height]
  const l = Math.hypot(...d)
  return {
    dir: d.map((v) => v / l),
    color: ambient.color.map((v) => v * ambient.exposure * bright),
    lamp: [x, y, height],
    pool: ambient.pool,
    shadow: ambient.shadow,
    soft: ambient.soft,
  }
}

export const DEFAULT_LAMP: [number, number] = [0.2, 0.05]
