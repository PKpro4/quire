// Hyphenation points from Hyphenopoly's TeX patterns (Chromium on Linux
// ships no hyphenation dictionaries, so CSS 'hyphens: auto' does nothing).
import H from 'hyphenopoly'

type Hyphenator = (word: string) => string
const engines = new Map<string, Promise<Hyphenator | null>>()

/** Pattern name for a BCP 47 language tag, if there are patterns for it. */
function patternFor(tag: string): string | null {
  const t = tag.toLowerCase()
  const langs = H.supportedLanguages as string[]
  if (langs.includes(t)) return t
  const base = t.split('-')[0]
  if (base === 'en') return t.includes('gb') || t.includes('uk') ? 'en-gb' : 'en-us'
  if (base === 'el') return 'el-monoton'
  return langs.includes(base) ? base : null
}

/** A function that puts soft hyphens (U+00AD) at the break points of a word,
 *  or null if the language has no patterns. */
export function hyphenator(tag: string): Promise<Hyphenator | null> {
  const lang = patternFor(tag || 'en')
  if (!lang) return Promise.resolve(null)
  let e = engines.get(lang)
  if (!e) {
    const result = H.config({
      require: [lang],
      hyphen: '\u00AD',
      minWordLength: 5,
      loader: (file: string) => window.typesetterHost.pattern(file),
    }) as Map<string, Promise<Hyphenator>>
    e = result.get(lang)!.then(
      (h) => {
        const cache = new Map<string, string>() // a book repeats its words
        return (w: string) => {
          let r = cache.get(w)
          if (r === undefined) cache.set(w, (r = h(w)))
          return r
        }
      },
      () => null,
    )
    engines.set(lang, e)
  }
  return e
}
