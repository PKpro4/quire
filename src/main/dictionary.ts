// Offline English dictionary: WordNet 3.1 (Princeton, free licence), read
// straight from its database files. The index files are sorted, so a word is
// found by binary search over the file's lines; its senses are read from the
// data files at the byte offsets the index gives.
import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const POS = { noun: 'noun', verb: 'verb', adj: 'adjective', adv: 'adverb' } as const
type Pos = keyof typeof POS
export type Definition = { word: string; senses: { pos: string; gloss: string; synonyms: string[] }[] }

// Inflections back to the base form (WordNet's "morphy" suffix rules; the
// irregular-form lists are not in the npm package, so "went" stays "went").
const RULES: Record<Pos, [string, string][]> = {
  noun: [['s', ''], ['ses', 's'], ['xes', 'x'], ['zes', 'z'], ['ches', 'ch'], ['shes', 'sh'], ['men', 'man'], ['ies', 'y']],
  verb: [['s', ''], ['ies', 'y'], ['es', 'e'], ['es', ''], ['ed', 'e'], ['ed', ''], ['ing', 'e'], ['ing', '']],
  adj: [['er', ''], ['est', ''], ['er', 'e'], ['est', 'e'], ['ier', 'y'], ['iest', 'y']],
  adv: [],
}
const MAX_SENSES = 3 // per part of speech

const files = new Map<string, Buffer>()
function file(name: string) {
  let f = files.get(name)
  if (!f) files.set(name, (f = readFileSync(join(app.getAppPath(), 'node_modules/wordnet-db/dict', name))))
  return f
}

/** The index line for a lemma, by binary search over the sorted lines. */
function indexLine(pos: Pos, lemma: string): string | null {
  const buf = file(`index.${pos}`)
  const key = Buffer.from(lemma + ' ')
  let lo = 0
  let hi = buf.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const start = mid > 0 ? buf.lastIndexOf(10, mid - 1) + 1 : 0 // start of the line holding mid
    const end = buf.indexOf(10, start)
    const line = buf.subarray(start, end < 0 ? buf.length : end)
    if (line[0] === 32) {
      // the licence header (lines start with spaces) sorts before every word
      lo = (end < 0 ? buf.length : end) + 1
      continue
    }
    const cmp = Buffer.compare(line.subarray(0, key.length), key)
    if (cmp === 0) return line.toString('utf8')
    if (cmp < 0) lo = (end < 0 ? buf.length : end) + 1
    else hi = start
  }
  return null
}

function synset(pos: Pos, offset: number) {
  const buf = file(`data.${pos}`)
  const end = buf.indexOf(10, offset)
  const line = buf.subarray(offset, end).toString('utf8')
  const [head, gloss = ''] = line.split(' | ')
  const f = head.split(' ')
  const count = parseInt(f[3], 16)
  const words = Array.from({ length: count }, (_, i) => f[4 + 2 * i].replace(/_/g, ' ').replace(/\(.*\)$/, ''))
  return { words, gloss: gloss.trim() }
}

function baseForms(word: string, pos: Pos) {
  const forms = [word]
  for (const [suffix, repl] of RULES[pos]) {
    if (!word.endsWith(suffix) || word.length <= suffix.length + 1) continue
    const base = word.slice(0, -suffix.length) + repl
    forms.push(base)
    // stopped -> stop, running -> run
    if (!repl && /([b-df-hj-np-tv-z])\1$/.test(base)) forms.push(base.slice(0, -1))
  }
  return forms
}

export function define(raw: string): Definition | null {
  const word = raw.toLowerCase().trim().replace(/[’']s$/, '').replace(/[^\p{L}\p{N}' -]/gu, '').replace(/\s+/g, '_')
  if (!word) return null
  let shown = ''
  const senses: Definition['senses'] = []
  for (const pos of Object.keys(POS) as Pos[]) {
    for (const form of baseForms(word, pos)) {
      const line = indexLine(pos, form)
      if (!line) continue
      const f = line.split(' ')
      const ptrs = Number(f[3])
      const nSynsets = Number(f[2])
      const offsets = f.slice(6 + ptrs, 6 + ptrs + nSynsets).map(Number)
      shown ||= form.replace(/_/g, ' ')
      for (const o of offsets.slice(0, MAX_SENSES)) {
        const s = synset(pos, o)
        senses.push({ pos: POS[pos], gloss: s.gloss, synonyms: s.words.filter((w) => w.toLowerCase() !== form.replace(/_/g, ' ')).slice(0, 4) })
      }
      break
    }
  }
  return senses.length ? { word: shown, senses } : null
}
