// Questions about the laid-out text, answered by the typesetter window (it
// holds the DOM of every page). Page coordinates are CSS px from the page's
// top left corner.
import type { Annotation } from '../../preload/index'

const q = <T>(method: string, ...args: unknown[]) => window.quire.query(method, ...args) as Promise<T>

export type Span = { section: number; start: number; end: number; text: string }
export type PageRect = { x: number; y: number; w: number; h: number }
export type Followed =
  | { kind: 'note'; label: string; html: string }
  | { kind: 'jump'; loc: number }
  | { kind: 'external'; href: string }
  | null
type Anchored = Pick<Annotation, 'section' | 'start' | 'end'> & { ink: NonNullable<Annotation['ink']> }

export const text = {
  /** the reader's annotations, for the typesetter to draw into the pages */
  annotate: (list: Annotation[]) => q<null>('annotate', list),
  hit: (page: number, x: number, y: number) =>
    q<{ section: number; offset: number; onText: boolean; link: string | null } | null>('hit', page, x, y),
  word: (page: number, x: number, y: number) => q<Span | null>('word', page, x, y),
  rects: (section: number, start: number, end: number, pages: number[]) =>
    q<{ index: number; rects: PageRect[] }[]>('rects', section, start, end, pages),
  text: (section: number, start: number, end: number) => q<string>('text', section, start, end),
  underline: (page: number, x0: number, x1: number, y: number) => q<Span | null>('underline', page, x0, x1, y),
  anchorInk: (page: number, pts: number[]) => q<Anchored | null>('anchorInk', page, pts),
  erase: (page: number, path: number[]) => q<string[]>('erase', page, path),
  follow: (section: number, href: string) => q<Followed>('follow', section, href),
  slips: (pages: number[]) => q<{ id: string; index: number; y: number }[]>('slips', pages),
  titles: () => q<{ book: string; chapters: string[] }>('titles'),
  find: (section: number, needle: string) => q<number | null>('find', section, needle),
}
