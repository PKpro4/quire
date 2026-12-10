import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Annotation, BookPatch, BookState } from '../main/db'
import type { Definition } from '../main/dictionary'
import type { ShelfBook } from '../main/library'
import type { Typography } from '../main/typesetter'

export type { Annotation, BookPatch, BookState, Definition, ShelfBook, Typography }
export type OpenedBook =
  | { kind: 'pdf'; path: string; title: string; state: BookState; data: Uint8Array }
  | { kind: 'reflow'; path: string; title: string; state: BookState }

/** Sections are measured in order, so a layout always covers a prefix of the book. */
export type Layout = { run: number; pageCount: number; sectionStarts: number[]; complete: boolean }

const api = {
  config: (): Promise<{
    initialBook: string | null
    books: string[]
    test: 'selftest' | 'poses' | 'bench' | 'type' | 'shelf' | null
    libraryFolder: string
    hasAccel: boolean
    lamp: [number, number] | null
    ambient: string | null
    type: Typography | null
    sound: Partial<import('../renderer/sound/sound').SoundSettings> | null
  }> => ipcRenderer.invoke('app:config'),
  setLamp: (pos: [number, number]): Promise<void> => ipcRenderer.invoke('settings:set', 'lamp', pos),
  setAmbient: (mode: string): Promise<void> => ipcRenderer.invoke('settings:set', 'ambient', mode),
  setSound: (s: object): Promise<void> => ipcRenderer.invoke('settings:set', 'sound', s),
  setTypography: (type: Typography): Promise<void> => ipcRenderer.invoke('settings:set', 'type', type),
  /** gravity in g along the device axes (x right, y up, z out of the screen) */
  onAccel: (cb: (g: [number, number, number]) => void) => ipcRenderer.on('sensor:accel', (_e, g) => cb(g)),
  /** Every book for the shelf (folders scanned, metadata cached). */
  libraryBooks: (): Promise<ShelfBook[]> => ipcRenderer.invoke('library:books'),
  /** A book was added, renamed or removed in a watched folder. */
  onLibraryChanged: (cb: () => void) => ipcRenderer.on('library:changed', () => cb()),
  /** A book opened from the file manager while Quire runs. */
  onOpenRequest: (cb: (path: string) => void) => ipcRenderer.on('book:open-request', (_e, path: string) => cb(path)),
  chooseBook: (): Promise<string | null> => ipcRenderer.invoke('book:choose'),
  openBook: (path: string): Promise<OpenedBook> => ipcRenderer.invoke('book:open', path),
  layout: (width: number, height: number, dpr: number, spread: boolean, type: Typography, needSection: number): Promise<Layout> =>
    ipcRenderer.invoke('ts:layout', width, height, dpr, spread, type, needSection),
  onLayoutProgress: (cb: (layout: Layout) => void) => ipcRenderer.on('ts:progress', (_e, layout: Layout) => cb(layout)),
  page: (index: number): Promise<{ width: number; height: number; data: Uint8Array }> =>
    ipcRenderer.invoke('ts:page', index),
  saveBook: (path: string, patch: BookPatch): Promise<void> => ipcRenderer.invoke('book:save', path, patch),
  /** rows: [bucket, read ms, turns], added to what is stored */
  addWear: (path: string, rows: [number, number, number][]): Promise<void> => ipcRenderer.invoke('book:wear', path, rows),
  putAnnotation: (path: string, a: Annotation): Promise<void> => ipcRenderer.invoke('annot:put', path, a),
  deleteAnnotation: (id: string): Promise<void> => ipcRenderer.invoke('annot:delete', id),
  /** Questions about the laid-out text, answered by the typesetter (see book/text.ts). */
  query: (method: string, ...args: unknown[]): Promise<unknown> => ipcRenderer.invoke('ts:query', method, args),
  define: (word: string): Promise<Definition | null> => ipcRenderer.invoke('dict:define', word),
  /** Saves Markdown where the reader chooses; resolves to the path, or null if cancelled. */
  exportNotes: (name: string, markdown: string): Promise<string | null> => ipcRenderer.invoke('notes:export', name, markdown),
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  // self-test only
  screenshot: (name: string, pngDataUrl: string): Promise<void> => ipcRenderer.invoke('test:screenshot', name, pngDataUrl),
  log: (msg: string) => ipcRenderer.send('test:log', msg),
  /** the whole window, menus and cards included */
  windowShot: (name: string): Promise<void> => ipcRenderer.invoke('test:window-shot', name),
  testCopyBook: (from: string, name: string): Promise<void> => ipcRenderer.invoke('test:copy-book', from, name),
  testRemoveBook: (name: string): Promise<void> => ipcRenderer.invoke('test:remove-book', name),
  memory: (label: string) => ipcRenderer.send('test:memory', label),
  quit: () => ipcRenderer.send('app:quit'),
  typesetCheck: (section: number): Promise<{ paragraphs: number; set: number; lines: number; hyphens: number; worst: number; mean: number; opener: boolean; bundled: boolean }> =>
    ipcRenderer.invoke('test:typeset-check', section),
}

contextBridge.exposeInMainWorld('quire', api)

export type QuireApi = typeof api
