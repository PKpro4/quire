// The reader's highlights, notes and pen strokes in one book: kept here,
// saved to the database, and handed to the typesetter, which draws them into
// the page images. Changes can be undone.
import type { Annotation } from '../../preload/index'
import { text } from './text'

type Op = { add?: Annotation; remove?: Annotation }

export class Annotations {
  private undoStack: Op[] = []

  constructor(
    private path: string,
    public list: Annotation[],
    /** called with the sections whose pages must be drawn again */
    private onChange: (sections: number[]) => void,
  ) {
    void text.annotate(list)
  }

  static make(fields: Omit<Annotation, 'id' | 'created' | 'note' | 'text' | 'ink' | 'color'> & Partial<Annotation>): Annotation {
    return { id: crypto.randomUUID(), created: Date.now(), note: '', text: '', ink: null, color: 'yellow', ...fields }
  }

  get(id: string) {
    return this.list.find((a) => a.id === id) ?? null
  }

  /** Highlights covering offset 'at' of a section, innermost (shortest) first. */
  highlightsAt(section: number, at: number) {
    return this.list
      .filter((a) => a.kind === 'highlight' && a.section === section && a.start <= at && at < a.end)
      .sort((a, b) => a.end - a.start - (b.end - b.start))
  }

  add(a: Annotation, undoable = true) {
    this.list = [...this.list, a]
    void window.quire.putAnnotation(this.path, a)
    if (undoable) this.undoStack.push({ add: a })
    this.changed([a.section])
  }

  update(a: Annotation) {
    const old = this.get(a.id)
    this.list = this.list.map((x) => (x.id === a.id ? a : x))
    void window.quire.putAnnotation(this.path, a)
    if (old) this.undoStack.push({ add: a, remove: old })
    this.changed([a.section])
  }

  remove(ids: string[]) {
    const gone = this.list.filter((a) => ids.includes(a.id))
    if (!gone.length) return
    this.list = this.list.filter((a) => !ids.includes(a.id))
    for (const a of gone) {
      void window.quire.deleteAnnotation(a.id)
      this.undoStack.push({ remove: a })
    }
    this.changed(gone.map((a) => a.section))
  }

  undo() {
    const op = this.undoStack.pop()
    if (!op) return false
    if (op.add) {
      this.list = this.list.filter((a) => a.id !== op.add!.id)
      void window.quire.deleteAnnotation(op.add.id)
    }
    if (op.remove) {
      this.list = [...this.list, op.remove]
      void window.quire.putAnnotation(this.path, op.remove)
    }
    this.changed([op.add?.section, op.remove?.section].filter((s) => s !== undefined) as number[])
    return true
  }

  private changed(sections: number[]) {
    void text.annotate(this.list).then(() => this.onChange([...new Set(sections)]))
  }
}
