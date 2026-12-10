// Drives an offscreen BrowserWindow that lays out reflowable books (EPUB,
// MOBI, FB2, CBZ via foliate-js) into fixed-size pages and rasterizes them.
// The reader UI turns these rasters into WebGL textures for the page curl.
import { app, BrowserWindow, ipcMain } from 'electron'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void }

/** Sections are measured in order, so the result always covers a prefix of the book. */
export type LayoutResult = { run: number; pageCount: number; sectionStarts: number[]; complete: boolean }
/** The reader's typography settings; font '' keeps the book's own. */
export type Typography = { font: string; size: number; leading: number; margins: number }
export type PageBitmap = { width: number; height: number; data: Uint8Array }

export class Typesetter {
  private win: BrowserWindow
  private loaded: Promise<void>
  private seq = 0
  private pending = new Map<number, Pending>()
  private tasks: { fn: () => Promise<unknown>; urgent: boolean; resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = []
  private busy = false
  private pixelSize = { width: 1, height: 1 }

  constructor(
    loadPage: (win: BrowserWindow, page: string) => Promise<void>,
    onProgress: (layout: LayoutResult) => void,
  ) {
    this.win = new BrowserWindow({
      show: false,
      width: 800,
      height: 1200,
      webPreferences: {
        offscreen: true,
        preload: join(__dirname, '../preload/typesetter.js'),
        sandbox: false,
      },
    })
    this.win.webContents.setFrameRate(60)
    // the typesetter's console (its errors, and its timing in test runs) goes to ours
    this.win.webContents.on('console-message', (e) => console.log(`typesetter: ${(e as unknown as { message: string }).message}`))
    ipcMain.on('ts:reply', (e, id: number, error: string | null, result: unknown) => {
      if (e.sender !== this.win.webContents) return
      const p = this.pending.get(id)
      if (!p) return
      this.pending.delete(id)
      if (error) p.reject(new Error(error))
      else p.resolve(result)
    })
    ipcMain.on('ts:progress', (e, layout: LayoutResult) => {
      if (e.sender === this.win.webContents) onProgress(layout)
    })
    ipcMain.handle('ts:pattern', (e, file: string) => {
      if (e.sender !== this.win.webContents) throw new Error('not the typesetter')
      return readFile(join(app.getAppPath(), 'node_modules/hyphenopoly/patterns', basename(file)))
    })
    ipcMain.handle('ts:font', (e, file: string) => {
      if (e.sender !== this.win.webContents) throw new Error('not the typesetter')
      return readFile(join(__dirname, '../renderer/fonts', basename(file)))
    })
    this.loaded = loadPage(this.win, 'typesetter')
  }

  private async call<T>(method: string, ...args: unknown[]): Promise<T> {
    await this.loaded
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.win.webContents.send('ts:call', id, method, args)
    })
  }

  // All typesetter work is serialized: the window shows one page at a time.
  // Urgent work (the reader's touch: hit tests, selections) goes ahead of
  // queued page renders.
  private serial<T>(fn: () => Promise<T>, urgent = false): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const task = { fn, urgent, resolve: resolve as (v: unknown) => void, reject }
      const at = urgent ? this.tasks.findIndex((t) => !t.urgent) : -1
      if (at < 0) this.tasks.push(task)
      else this.tasks.splice(at, 0, task)
      void this.drain()
    })
  }
  private async drain() {
    if (this.busy) return
    this.busy = true
    for (let t = this.tasks.shift(); t; t = this.tasks.shift()) {
      try {
        t.resolve(await t.fn())
      } catch (e) {
        t.reject(e)
      }
    }
    this.busy = false
  }

  /** A question about the laid-out text (see the typesetter's call handler). */
  query(method: string, args: unknown[]) {
    return this.serial(() => this.call(method, ...args), true)
  }

  open(data: Uint8Array, name: string) {
    return this.serial(() => this.call<{ title: string }>('open', data, name))
  }

  /** Resolves once sections 0..needSection are measured; later sections are
   *  measured in the background and reported through onProgress. */
  layout(width: number, height: number, dpr: number, spread: boolean, type: Typography, needSection: number) {
    // Not queued: a layout still measuring for old settings stops at once
    // (and rejects), instead of finishing before this one may start.
    void this.call('cancel')
    return this.serial(async () => {
      this.pixelSize = { width: Math.round(width * dpr), height: Math.round(height * dpr) }
      // One extra pixel row below the page holds the frame marker (see page()).
      this.win.setContentSize(this.pixelSize.width, this.pixelSize.height + 1)
      return this.call<LayoutResult>('layout', { width, height, dpr, spread, type }, needSection)
    })
  }

  /** Self-test: line-breaking statistics of section i. */
  check(i: number) {
    return this.serial(() => this.call('check', i))
  }

  page(index: number): Promise<PageBitmap> {
    return this.serial(async () => {
      // A frame delivered by the paint event can still predate the change, so
      // the typesetter paints a sequence marker below the page and we wait
      // for a frame carrying our marker. Listen before asking: the frame can
      // arrive before the 'show' call returns.
      const mark = ++this.seq & 0xff
      const frame = this.frameWithMarker(mark)
      await this.call('show', index, mark)
      const img = (await frame).crop({ x: 0, y: 0, ...this.pixelSize })
      const { width, height } = img.getSize()
      const bgra = img.toBitmap()
      // BGRA -> RGBA so the renderer can upload it directly.
      const px = new Uint32Array(bgra.buffer, bgra.byteOffset, bgra.byteLength >> 2)
      for (let i = 0; i < px.length; i++) {
        const v = px[i]
        px[i] = (v & 0xff00ff00) | ((v >>> 16) & 0xff) | ((v & 0xff) << 16)
      }
      return { width, height, data: new Uint8Array(bgra.buffer, bgra.byteOffset, bgra.byteLength) }
    })
  }

  private frameWithMarker(mark: number): Promise<Electron.NativeImage> {
    const wc = this.win.webContents
    const { width, height } = this.pixelSize
    return new Promise((resolve, reject) => {
      // The marker change always produces a frame; the nudge is only a safety net.
      const nudge = setTimeout(() => wc.invalidate(), 500)
      const timeout = setTimeout(() => {
        wc.off('paint', onPaint)
        reject(new Error('typesetter frame timeout'))
      }, 3000)
      const onPaint = (_e: unknown, _dirty: unknown, image: Electron.NativeImage) => {
        const px = image.crop({ x: 0, y: height, width: Math.min(8, width), height: 1 }).toBitmap()
        // BGRA; the marker is rgb(mark, 255 - mark, 0x55)
        if (Math.abs(px[2] - mark) <= 1 && Math.abs(px[1] - (255 - mark)) <= 1 && Math.abs(px[0] - 0x55) <= 1) {
          clearTimeout(nudge)
          clearTimeout(timeout)
          wc.off('paint', onPaint)
          resolve(image)
        }
      }
      wc.on('paint', onPaint)
    })
  }

  destroy() {
    this.win.destroy()
  }
}
