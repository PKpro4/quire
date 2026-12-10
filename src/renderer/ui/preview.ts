// The page preview card shown while riffling through a stack.
import type { Source } from '../book/pages'

const PAUSE_MS = 120

export class Preview {
  private el = document.getElementById('preview') as HTMLDivElement
  private canvas = this.el.querySelector('canvas') as HTMLCanvasElement
  private label = this.el.querySelector('.label') as HTMLDivElement
  private want = -1
  private drawn = -1
  private busy = false
  private source: Source | null = null

  show(source: Source, page: number, count: number, x: number, y: number, w: number, h: number) {
    this.source = source
    this.el.hidden = false
    Object.assign(this.el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` })
    this.label.textContent = `${page + 1} / ${count}`
    if (this.canvas.width !== Math.round(w * devicePixelRatio)) {
      this.canvas.width = Math.round(w * devicePixelRatio)
      this.canvas.height = Math.round(h * devicePixelRatio)
      this.drawn = -1
    }
    // Rasterizing a page competes with drawing for the GPU, so the page itself
    // is fetched only once the finger pauses; the number follows at once.
    if (page !== this.want) {
      this.want = page
      clearTimeout(this.timer)
      this.timer = window.setTimeout(() => void this.pump(), PAUSE_MS)
    }
  }
  private timer = 0

  hide() {
    this.el.hidden = true
    this.want = -1
    clearTimeout(this.timer)
  }

  get visible() {
    return !this.el.hidden
  }

  /** One page render in flight; always the latest wanted page next. */
  private async pump() {
    if (this.busy || this.want < 0 || this.want === this.drawn || !this.source) return
    this.busy = true
    const page = this.want
    try {
      const img = await this.source.render(page)
      const ctx = this.canvas.getContext('2d')!
      let src: CanvasImageSource
      if (img instanceof HTMLCanvasElement) src = img
      else {
        const tmp = document.createElement('canvas')
        tmp.width = img.width
        tmp.height = img.height
        tmp.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0)
        src = tmp
      }
      ctx.drawImage(src, 0, 0, this.canvas.width, this.canvas.height)
      this.drawn = page
    } catch {
      // keep the previous preview
    } finally {
      this.busy = false
    }
    void this.pump()
  }
}
