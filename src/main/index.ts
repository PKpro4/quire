import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { Db, type Annotation, type BookPatch } from './db'
import { define } from './dictionary'
import { BOOK_EXT, Library, libraryDirs } from './library'
import { watchAccelerometer } from './sensors'
import { Typesetter, type Typography } from './typesetter'

app.commandLine.appendSwitch('ozone-platform-hint', 'auto')

const args = process.argv.slice(1)
// --selftest=<dir>: scripted checks + screenshots in a fixed-size offscreen window.
// --bench: frame-time benchmark in a visible fullscreen window.
const selftestDir = args.find((a) => a.startsWith('--selftest='))?.slice('--selftest='.length) ?? null
const bench = args.includes('--bench')
const posesOnly = args.includes('--poses') // with --selftest: only the finger poses (shadow review)
const typeOnly = args.includes('--typeshots') // with --selftest: only the typesetting review shots
const shelfOnly = args.includes('--shelf') // with --selftest: only the shelf and sound checks
// --library=<dir>: test runs shelve <dir> (and <dir>/Calibre Library) instead of ~/Books
const libraryArg = args.find((a) => a.startsWith('--library='))?.slice('--library='.length) ?? null
const testRun = !!selftestDir || bench // test runs use an in-memory database: page 1, nothing saved
const booksIn = (list: string[]) => list.filter((a) => BOOK_EXT.test(a) && existsSync(a) && statSync(a).isFile()).map((a) => resolve(a))
const argBooks = booksIn(args)

// One Quire at a time: opening a book from the file manager while Quire runs
// opens it in the running window. (Test runs are separate instances.)
if (!testRun && !app.requestSingleInstanceLock()) app.exit(0)
let mainWin: BrowserWindow | null = null
let pendingBook: string | null = null // macOS hands files over in an event, possibly before the window exists
function openRequested(path: string) {
  const w = mainWin
  if (w && !w.webContents.isLoading()) {
    w.webContents.send('book:open-request', path)
    if (w.isMinimized()) w.restore()
    w.focus()
  } else pendingBook = path
}
app.on('second-instance', (_e, argv) => {
  const [book] = booksIn(argv.slice(1))
  if (book) openRequested(book)
  else mainWin?.focus()
})
app.on('open-file', (e, path) => {
  e.preventDefault()
  openRequested(path)
})


function loadPage(win: BrowserWindow, page: string): Promise<void> {
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL)
    return win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${page}.html`)
  return win.loadFile(join(__dirname, `../renderer/${page}.html`))
}

app.whenReady().then(async () => {
  const userData = app.getPath('userData')
  const db = testRun ? new Db(':memory:') : new Db(join(userData, 'quire.db'), join(userData, 'state.json'))
  const lastBook = db.getMeta('lastBook')
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    backgroundColor: '#1e1a17',
    title: 'Quire',
    icon: join(__dirname, '../../build/icon.png'),
    autoHideMenuBar: true,
    show: !selftestDir,
    fullscreen: bench,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      offscreen: !!selftestDir,
      autoplayPolicy: 'no-user-gesture-required', // paper and room sounds
    },
  })
  mainWin = win
  win.on('closed', () => app.quit())

  // The shelf: ~/Books (created on first run), a Calibre library if there is one,
  // and every book opened from elsewhere.
  const dirs = libraryArg ? { folder: resolve(libraryArg), calibre: join(resolve(libraryArg), 'Calibre Library') } : libraryDirs(app.getPath('home'))
  if (!testRun) mkdirSync(dirs.folder, { recursive: true })
  const library = new Library(db, dirs.folder, dirs.calibre, () => win.webContents.send('library:changed'))
  library.watch()
  ipcMain.handle('library:books', () => library.books())
  const typesetter = new Typesetter(loadPage, (layout) => win.webContents.send('ts:progress', layout))
  // Test runs leave the sensor alone so their screenshots don't depend on how the laptop is held.
  const hasAccel = !testRun && watchAccelerometer((g) => win.webContents.send('sensor:accel', g))

  ipcMain.handle('app:config', () => ({
    initialBook: argBooks[0] ?? pendingBook ?? (lastBook && existsSync(lastBook) ? lastBook : null),
    books: argBooks,
    test: selftestDir ? (posesOnly ? 'poses' : typeOnly ? 'type' : shelfOnly ? 'shelf' : 'selftest') : bench ? 'bench' : null,
    libraryFolder: dirs.folder,
    hasAccel,
    // app-wide settings (the reading room, not the book)
    lamp: JSON.parse(db.getMeta('lamp') ?? 'null') as [number, number] | null,
    ambient: db.getMeta('ambient'),
    type: JSON.parse(db.getMeta('type') ?? 'null') as Typography | null,
    sound: JSON.parse(db.getMeta('sound') ?? 'null') as object | null,
  }))
  ipcMain.handle('settings:set', (_e, key: 'lamp' | 'ambient' | 'type' | 'sound', value: unknown) =>
    db.setMeta(key, typeof value === 'string' ? value : JSON.stringify(value)),
  )

  ipcMain.handle('book:choose', async () => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Books', extensions: ['epub', 'pdf', 'mobi', 'azw', 'azw3', 'fb2', 'fbz', 'cbz'] }],
    })
    return r.canceled ? null : r.filePaths[0]
  })

  ipcMain.handle('book:open', async (_e, path: string) => {
    const data = await readFile(path)
    const state = db.load(path)
    db.setMeta('lastBook', path)
    db.opened(path)
    if (data.subarray(0, 5).toString('latin1') === '%PDF-')
      return { kind: 'pdf', path, title: basename(path), state, data }
    const { title } = await typesetter.open(data, basename(path))
    return { kind: 'reflow', path, title, state }
  })

  ipcMain.handle('ts:layout', (_e, w: number, h: number, dpr: number, spread: boolean, type: Typography, need: number) =>
    typesetter.layout(w, h, dpr, spread, type, need),
  )
  ipcMain.handle('ts:page', (_e, i: number) => typesetter.page(i))
  const QUERIES = new Set(['annotate', 'hit', 'word', 'rects', 'text', 'underline', 'anchorInk', 'erase', 'follow', 'slips', 'titles', 'find'])
  ipcMain.handle('ts:query', (_e, method: string, args: unknown[]) => {
    if (!QUERIES.has(method)) throw new Error(`unknown query ${method}`)
    return typesetter.query(method, args)
  })
  ipcMain.handle('test:typeset-check', (_e, i: number) => typesetter.check(i))

  ipcMain.handle('book:save', (_e, path: string, patch: BookPatch) => db.save(path, patch))
  ipcMain.handle('annot:put', (_e, path: string, a: Annotation) => db.putAnnotation(path, a))
  ipcMain.handle('annot:delete', (_e, id: string) => db.deleteAnnotation(id))
  ipcMain.handle('dict:define', (_e, word: string) => define(word))
  ipcMain.handle('notes:export', async (_e, name: string, markdown: string) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: join(app.getPath('documents'), name), filters: [{ name: 'Markdown', extensions: ['md'] }] })
    if (r.canceled || !r.filePath) return null
    await writeFile(r.filePath, markdown)
    return r.filePath
  })
  ipcMain.handle('book:wear', (_e, path: string, rows: [number, number, number][]) => db.addWear(path, rows))

  ipcMain.on('test:memory', (_e, label: string) => {
    const mb = (kb: number) => (kb / 1024).toFixed(0)
    const metrics = app.getAppMetrics()
    const rows = metrics.map((m) => `${m.type} ${mb(m.memory.workingSetSize)}`)
    const total = metrics.reduce((a, m) => a + m.memory.workingSetSize, 0)
    console.log(`memory ${label}: ${mb(total)} MB total (${rows.join(', ')})`)
  })
  ipcMain.on('app:quit', () => app.quit())

  if (selftestDir) {
    await mkdir(selftestDir, { recursive: true })
    ipcMain.handle('test:window-shot', async (_e, name: string) =>
      writeFile(join(selftestDir, `${name}.png`), (await win.webContents.capturePage()).toPNG()),
    )
    // the shelf test adds a book to its (test) library folder and takes it away again
    ipcMain.handle('test:copy-book', (_e, from: string, name: string) => copyFile(from, join(dirs.folder, name)))
    ipcMain.handle('test:remove-book', (_e, name: string) => rm(join(dirs.folder, name), { force: true }))
    ipcMain.handle('test:screenshot', (_e, name: string, dataUrl: string) =>
      writeFile(join(selftestDir, `${name}.png`), Buffer.from(dataUrl.split(',')[1], 'base64')),
    )
  }
  ipcMain.on('test:log', (_e, msg: string) => console.log(msg))

  await loadPage(win, 'index')
  win.webContents.setVisualZoomLevelLimits(1, 1) // pinch must not zoom the UI
})
