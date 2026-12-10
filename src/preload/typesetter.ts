import { contextBridge, ipcRenderer } from 'electron'

type Handler = (method: string, args: unknown[]) => Promise<unknown>

contextBridge.exposeInMainWorld('typesetterHost', {
  /** Hyphenation patterns (Hyphenopoly .wasm) by file name. */
  pattern(file: string): Promise<Uint8Array> {
    return ipcRenderer.invoke('ts:pattern', file)
  },
  /** A bundled font file (public/fonts) by name. */
  font(file: string): Promise<Uint8Array> {
    return ipcRenderer.invoke('ts:font', file)
  },
  progress(layout: unknown) {
    ipcRenderer.send('ts:progress', layout)
  },
  onCall(handler: Handler) {
    ipcRenderer.on('ts:call', async (_e, id: number, method: string, args: unknown[]) => {
      try {
        ipcRenderer.send('ts:reply', id, null, await handler(method, args))
      } catch (err) {
        ipcRenderer.send('ts:reply', id, String((err as Error)?.stack ?? err), null)
      }
    })
  },
})
