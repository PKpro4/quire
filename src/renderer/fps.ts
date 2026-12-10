// F3 overlay: frame rate while something is moving (idle frames aren't drawn).
export class FpsMeter {
  private el = document.createElement('div')
  private intervals: number[] = []
  private prev = 0
  private lastText = 0
  info = ''

  constructor(private gpu: string) {
    this.el.id = 'fps'
    this.el.hidden = true
    document.body.append(this.el)
  }

  toggle() {
    this.el.hidden = !this.el.hidden
    this.show(performance.now())
  }

  /** Call once per drawn frame; 'active' frames (animation or drag) count toward the rate. */
  frame(now: number, active: boolean) {
    if (active && this.prev && now - this.prev < 250) {
      this.intervals.push(now - this.prev)
      if (this.intervals.length > 120) this.intervals.shift()
    }
    this.prev = active ? now : 0
    if (now - this.lastText > 250) this.show(now)
  }

  /** Stats over the recorded intervals; also used by the self-test benchmark. */
  stats(intervals = this.intervals) {
    if (!intervals.length) return null
    const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length
    const sorted = [...intervals].sort((a, b) => a - b)
    return {
      fps: 1000 / avg,
      worstMs: sorted[sorted.length - 1],
      p95Ms: sorted[Math.floor(sorted.length * 0.95)],
      frames: intervals.length,
    }
  }

  private show(now: number) {
    this.lastText = now
    if (this.el.hidden) return
    const s = this.stats()
    this.el.textContent =
      (s ? `${s.fps.toFixed(1)} fps  p95 ${s.p95Ms.toFixed(1)} ms  worst ${s.worstMs.toFixed(1)} ms` : 'no motion yet') +
      `\n${this.info}\n${this.gpu}`
  }
}
